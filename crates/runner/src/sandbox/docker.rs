use super::{Budget, Snapshot};
use kipivo_wire::BotEnvironment;
use std::env;
use std::process::{Command, Output};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

fn valid_remote_host(host: &str) -> bool {
    let Some(address) = host.strip_prefix("ssh://") else {
        return false;
    };
    let valid_name = |name: &str| {
        !name.is_empty()
            && !name.starts_with('-')
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    let endpoint = match address.split_once('@') {
        Some((user, host)) if valid_name(user) => host,
        Some(_) => return false,
        None => address,
    };
    match endpoint.split_once(':') {
        Some((host, port)) => valid_name(host) && port.parse::<u16>().is_ok_and(|p| p != 0),
        None => valid_name(endpoint),
    }
}

fn remote_host() -> Result<String, String> {
    env::var("KIPIVO_BOT_REMOTE_HOST")
        .ok()
        .filter(|host| valid_remote_host(host))
        .ok_or("Remote sandbox requires trusted KIPIVO_BOT_REMOTE_HOST=ssh://user@host".into())
}

fn docker(host: &str) -> Command {
    let mut command = Command::new("docker");
    command
        .env_remove("DOCKER_CONTEXT")
        .env_remove("DOCKER_HOST")
        .arg(format!("--host={host}"));
    command
}

fn checked(output: Output) -> Result<String, String> {
    if !output.status.success() {
        return Err("Docker sandbox unavailable. Check host, image and file limits".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

struct Container {
    id: String,
    host: String,
}

impl Drop for Container {
    fn drop(&mut self) {
        let cleanup = Budget {
            deadline: Instant::now() + Duration::from_secs(10),
            cancelled: &AtomicBool::new(false),
        };
        let _ = cleanup.execute(docker(&self.host).args(["rm", "-fv", &self.id]), None);
    }
}

fn settings(environment: BotEnvironment, budget: &Budget<'_>) -> Result<(String, String), String> {
    let host = if environment == BotEnvironment::Remote {
        remote_host()?
    } else {
        let endpoint = checked(budget.execute(
            Command::new("docker").args([
                "context",
                "inspect",
                "--format",
                "{{.Endpoints.docker.Host}}",
            ]),
            None,
        )?)?;
        if !endpoint.starts_with("unix:///") {
            return Err("Local container requires a Unix socket Docker context".into());
        }
        endpoint
    };
    let image = env::var("KIPIVO_BOT_IMAGE").unwrap_or_else(|_| "node:24-slim".into());
    Ok((host, image))
}

pub(super) fn validate(environment: BotEnvironment) -> Result<(), String> {
    let budget = Budget {
        deadline: Instant::now() + Duration::from_secs(5),
        cancelled: &AtomicBool::new(false),
    };
    let (host, image) = settings(environment, &budget)?;
    checked(budget.execute(
        docker(&host).args(["image", "inspect", "--format", "{{.Id}}", "--", &image]),
        None,
    )?)
    .map(|_| ())
}

pub(super) fn run(
    environment: BotEnvironment,
    before: &Snapshot,
    script: &str,
    budget: &Budget<'_>,
) -> Result<(Output, Snapshot), String> {
    let (host, image) = settings(environment, budget)?;
    let id = checked(
        budget.execute(
            docker(&host).args([
                "create",
                "--pull=never",
                "--network=none",
                "--label=io.kipivo.bot-sandbox=true",
                "--log-driver=none",
                "--cap-drop=ALL",
                "--security-opt=no-new-privileges",
                "--pids-limit=128",
                "--memory=512m",
                "--cpus=1",
                "--user=65534:65534",
                "--workdir=/work",
                "--entrypoint=/bin/sleep",
                "--read-only",
                "--tmpfs=/work:rw,nosuid,nodev,size=128m,mode=0700,uid=65534,gid=65534",
                "--tmpfs=/tmp:rw,nosuid,nodev,size=32m",
                "--",
                &image,
                &(budget
                    .deadline
                    .saturating_duration_since(Instant::now())
                    .as_secs()
                    + 1)
                .to_string(),
            ]),
            None,
        )?,
    )?;
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Docker did not return a container ID".into());
    }
    let container = Container { host, id };
    checked(budget.execute(docker(&container.host).args(["start", &container.id]), None)?)?;
    // Docker cp bypasses tmpfs mounts. Stream via the container's tar process so the
    // project's files never touch a persistent container layer or host bind mount.
    checked(budget.pipe(
        docker(&container.host).args(["exec", "-i", &container.id, "/bin/tar", "-xf", "-"]),
        Some(before.archive().map_err(|e| e.to_string())?),
        1024,
    )?)?;
    let output = budget.execute(
        docker(&container.host).args(["exec", "-i", &container.id, "/bin/sh", "-s"]),
        Some(script),
    )?;
    if !output.status.success() {
        return Ok((output, Snapshot::default()));
    }
    const MAX_ARCHIVE: u64 = 96 * 1024 * 1024;
    let files = budget.pipe(
        docker(&container.host).args(["exec", &container.id, "/bin/tar", "-cf", "-", "."]),
        None,
        MAX_ARCHIVE + 1,
    )?;
    if !files.status.success() || files.stdout.len() as u64 > MAX_ARCHIVE {
        return Err("Failed to collect bounded container output".into());
    }
    let snapshot = Snapshot::from_archive(&files.stdout).map_err(|e| e.to_string())?;
    Ok((output, snapshot))
}

#[cfg(test)]
mod tests {
    use super::valid_remote_host;

    #[test]
    fn remote_host_requires_an_ssh_endpoint_without_plaintext_credentials() {
        assert!(valid_remote_host("ssh://user@runner.example.org:2222"));
        assert!(valid_remote_host("ssh://runner"));
        for invalid in [
            "tcp://example.org:2375",
            "unix:///tmp/docker.sock",
            "ssh://-option",
            "ssh://user:password@host",
            "ssh://host/path",
            "ssh://host:0",
        ] {
            assert!(!valid_remote_host(invalid));
        }
    }
}
