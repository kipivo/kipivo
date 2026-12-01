use anyhow::{Result, ensure};
use rustix::fs::OFlags;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

use crate::process::{self, ProcessError};

const CHECK_TIMEOUT: Duration = Duration::from_secs(120);
const CHECK_OUTPUT: usize = 4 * 1024;

#[derive(Deserialize, Default)]
pub(super) struct Checks {
    #[serde(default)]
    pub(super) checks: BTreeMap<String, String>,
    pub(super) artifact: Option<String>,
    #[serde(skip)]
    pub(super) isolation_program: Option<PathBuf>,
    pub(super) preview: Option<toml::Value>,
}

impl Checks {
    pub(super) fn parse(value: &str) -> Result<Self> {
        let checks: Self =
            toml::from_str(value).map_err(|_| anyhow::anyhow!("invalid .kipivo.toml"))?;
        ensure!(checks.checks.len() <= 32, "too many checks (maximum 32)");
        Ok(checks)
    }
}

pub(super) async fn execute_check(
    cwd: &Path,
    name: &str,
    script: &str,
    isolation_program: Option<&Path>,
    cancel: &CancellationToken,
) -> Result<Option<Value>> {
    let (command, _sandbox_home) = if let Some(program) = isolation_program {
        let (command, home) = crate::executor::codex_isolation::check_command(
            program,
            cwd,
            "/bin/sh",
            &["-c", script],
        )?;
        (command, Some(home))
    } else {
        let mut command = process::command("/bin/sh", cwd);
        command.args(["-c", script]);
        (command, None)
    };
    let result = match process::run(command, None, CHECK_OUTPUT, CHECK_TIMEOUT, cancel).await {
        Ok(output) => {
            let (stdout, stdout_truncated) = super::bounded(output.stdout, CHECK_OUTPUT);
            let (stderr, stderr_truncated) = super::bounded(output.stderr, CHECK_OUTPUT);
            json!({"name": name, "status": if output.status.success() { "passed" } else { "failed" }, "exitCode": output.status.code(), "stdout": stdout, "stderr": stderr, "truncated": output.truncated || stdout_truncated || stderr_truncated})
        }
        Err(ProcessError::Timeout) => json!({"name": name, "status": "timeout"}),
        Err(ProcessError::Cancelled) => return Ok(None),
        Err(ProcessError::Io(error)) => {
            json!({"name": name, "status": "failed", "message": error.to_string()})
        }
    };
    Ok(Some(result))
}

/// Validate a checkout's configuration. Local execution requires explicit opt-in.
pub async fn validate_checks(path: &Path, dry_run: bool) -> Result<Value> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path.join(".kipivo.toml"))
        .map_err(|_| anyhow::anyhow!("could not open .kipivo.toml as a regular file"))?;
    ensure!(
        file.metadata()?.is_file(),
        ".kipivo.toml must be a regular file"
    );
    let limit = crate::git::GIT_OUTPUT_LIMIT as u64;
    let mut text = String::new();
    file.take(limit + 1)
        .read_to_string(&mut text)
        .map_err(|_| anyhow::anyhow!("invalid .kipivo.toml"))?;
    ensure!(
        text.len() as u64 <= limit,
        ".kipivo.toml exceeds the runner size limit"
    );
    let checks = Checks::parse(&text)?;
    let names = checks.checks.keys().cloned().collect::<Vec<_>>();
    let mut results = Vec::new();
    if dry_run {
        let cancel = CancellationToken::new();
        let run = async {
            for (name, command) in checks.checks {
                if let Some(result) = execute_check(path, &name, &command, None, &cancel).await? {
                    results.push(result);
                }
            }
            anyhow::Ok(())
        };
        tokio::select! {
            result = tokio::time::timeout(super::RUN_TIMEOUT, run) => {
                result.map_err(|_| anyhow::anyhow!("local check suite timed out"))??;
            }
            signal = tokio::signal::ctrl_c() => {
                signal?;
                cancel.cancel();
                anyhow::bail!("local checks interrupted");
            }
        }
    }
    Ok(json!({"checks": names, "results": results, "dryRun": dry_run}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parser_checks_runner_limits() {
        let config = |count| {
            let mut text = String::from("[checks]\n");
            for index in 0..count {
                text.push_str(&format!("check_{index} = 'true'\n"));
            }
            text
        };
        assert!(Checks::parse(&config(32)).is_ok());
        assert!(Checks::parse(&config(33)).is_err());
        assert!(Checks::parse("[checks]\nfixture = false").is_err());
    }

    #[tokio::test]
    async fn local_check_execution_uses_runner_output_limits() -> Result<()> {
        let repository = tempfile::tempdir()?;
        let cancel = CancellationToken::new();
        let script = "head -c 5000 /dev/zero | tr '\\000' x; exit 42";
        let result = execute_check(repository.path(), "fixture", script, None, &cancel)
            .await?
            .unwrap();
        assert_eq!(result["status"], "failed");
        assert_eq!(result["exitCode"], 42);
        assert_eq!(result["truncated"], true);
        assert!(result["stdout"].as_str().unwrap().len() <= CHECK_OUTPUT);
        cancel.cancel();
        assert!(
            execute_check(repository.path(), "fixture", "exit 1", None, &cancel)
                .await?
                .is_none()
        );
        Ok(())
    }
}
