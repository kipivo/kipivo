use anyhow::{Context, Result, bail, ensure};
use clap::{Args, ValueEnum};
use kipivo_runner::{Home, wire::valid_runner_labels};
use serde_json::json;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Output as ProcessOutput,
    time::Duration,
};

use crate::output::Output;

#[derive(Clone, Copy, ValueEnum)]
enum Action {
    Install,
    Uninstall,
    Start,
    Stop,
    Restart,
    Status,
}

#[derive(Args)]
pub struct ServiceArgs {
    action: Action,
    /// Executor to use when installing the service.
    #[arg(long)]
    executor: Option<String>,
    /// Runner routing label (repeatable, for install).
    #[arg(long = "label")]
    labels: Vec<String>,
}

#[derive(Clone, Copy)]
enum Platform {
    Launchd,
    Systemd,
}

const LAUNCHD_NAME: &str = "com.kipivo.daemon";
const SYSTEMD_NAME: &str = "kipivod.service";

impl Platform {
    fn current() -> Result<Self> {
        match env::consts::OS {
            "macos" => Ok(Self::Launchd),
            "linux" => Ok(Self::Systemd),
            _ => bail!("user services are available on macOS and Linux"),
        }
    }

    fn path(self) -> Result<PathBuf> {
        let home = env::home_dir().context("cannot locate the user's home directory")?;
        Ok(match self {
            Self::Launchd => home.join(format!("Library/LaunchAgents/{LAUNCHD_NAME}.plist")),
            Self::Systemd => {
                let config = env::var_os("XDG_CONFIG_HOME")
                    .map(PathBuf::from)
                    .filter(|path| path.is_absolute())
                    .unwrap_or_else(|| home.join(".config"));
                config.join("systemd/user").join(SYSTEMD_NAME)
            }
        })
    }

    fn render(
        self,
        binary: &Path,
        home: &Path,
        user_home: Option<&Path>,
        executor: Option<&str>,
        labels: &[String],
    ) -> Result<String> {
        let binary = service_path(binary)?;
        let home = service_path(home)?;
        let path = service_env_path(self, user_home);
        let arguments = arguments(binary, executor, labels)?;
        Ok(match self {
            Self::Launchd => plist(&arguments, home, &path),
            Self::Systemd => unit(&arguments, home, &path),
        })
    }
}

fn service_env_path(platform: Platform, user_home: Option<&Path>) -> String {
    let mut entries = Vec::new();
    if let Some(root) = user_home
        .and_then(|path| service_path(path).ok())
        .filter(|value| !value.contains(':'))
    {
        let prefix = root.trim_end_matches('/');
        for suffix in [
            ".local/share/mise/shims",
            ".local/bin",
            ".bun/bin",
            ".cargo/bin",
        ] {
            entries.push(format!("{prefix}/{suffix}"));
        }
    }
    match platform {
        Platform::Launchd => {
            entries.extend(
                ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
                    .into_iter()
                    .map(str::to_owned),
            );
        }
        Platform::Systemd => {
            entries.extend(
                ["/usr/local/bin", "/usr/bin", "/bin"]
                    .into_iter()
                    .map(str::to_owned),
            );
        }
    }
    entries.join(":")
}

fn service_path(path: &Path) -> Result<&str> {
    let value = path.to_str().context("service requires UTF-8 paths")?;
    ensure!(
        path.is_absolute() && !value.chars().any(char::is_control),
        "invalid service path"
    );
    Ok(value)
}

fn arguments(binary: &str, executor: Option<&str>, labels: &[String]) -> Result<Vec<String>> {
    let mut args = vec![binary.into(), "daemon".into()];
    if let Some(executor) = executor {
        ensure!(
            (1..=80).contains(&executor.len())
                && executor.as_bytes()[0].is_ascii_alphanumeric()
                && executor
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte)),
            "invalid service executor"
        );
        args.extend(["--executor".into(), executor.into()]);
    }
    ensure!(valid_runner_labels(labels), "invalid runner labels");
    for label in labels {
        args.extend(["--label".into(), label.clone()]);
    }
    Ok(args)
}

fn xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn plist(args: &[String], home: &str, path: &str) -> String {
    let args = args
        .iter()
        .map(|arg| format!("    <string>{}</string>\n", xml(arg)))
        .collect::<String>();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LAUNCHD_NAME}</string>
  <key>ProgramArguments</key>
  <array>
{args}  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>KIPIVO_HOME</key><string>{}</string>
    <key>PATH</key><string>{}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
</dict>
</plist>
"#,
        xml(home),
        xml(path)
    )
}

fn quote_systemd(value: &str) -> String {
    format!(
        "\"{}\"",
        value
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace('%', "%%")
    )
}

fn unit(args: &[String], home: &str, path: &str) -> String {
    let args = args
        .iter()
        .map(|arg| quote_systemd(arg))
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "[Unit]\nDescription=Kipivo local runner\n\n[Service]\nExecStart=:{args}\nEnvironment={}\nEnvironment={}\nRestart=on-failure\nRestartSec=10s\n\n[Install]\nWantedBy=default.target\n",
        quote_systemd(&format!("KIPIVO_HOME={home}")),
        quote_systemd(&format!("PATH={path}"))
    )
}

async fn native(program: &str, args: &[&str]) -> Result<ProcessOutput> {
    let mut command = tokio::process::Command::new(program);
    command.args(args).kill_on_drop(true).env("LC_ALL", "C");
    tokio::time::timeout(Duration::from_secs(30), command.output())
        .await
        .context("native service manager timed out")?
        .context("could not reach the native service manager")
}

async fn checked(program: &str, args: &[&str]) -> Result<()> {
    let result = native(program, args).await?;
    ensure!(
        result.status.success(),
        "native service manager failed ({}); check the user service manager",
        result.status
    );
    Ok(())
}

async fn systemd(action: Action, path: &Path) -> Result<()> {
    const CTL: &str = "/usr/bin/systemctl";
    match action {
        Action::Install => {
            checked(CTL, &["--user", "daemon-reload"]).await?;
            checked(CTL, &["--user", "enable", SYSTEMD_NAME]).await?;
            checked(CTL, &["--user", "restart", SYSTEMD_NAME]).await?;
        }
        Action::Uninstall => {
            if path.try_exists()? {
                checked(CTL, &["--user", "disable", "--now", SYSTEMD_NAME]).await?;
                fs::remove_file(path)?;
                checked(CTL, &["--user", "daemon-reload"]).await?;
            }
        }
        Action::Start => checked(CTL, &["--user", "start", SYSTEMD_NAME]).await?,
        Action::Stop => checked(CTL, &["--user", "stop", SYSTEMD_NAME]).await?,
        Action::Restart => checked(CTL, &["--user", "restart", SYSTEMD_NAME]).await?,
        Action::Status => {}
    }
    Ok(())
}

const LAUNCHCTL: &str = "/bin/launchctl";

async fn launchd_domain() -> Result<String> {
    let result = native("/usr/bin/id", &["-u"]).await?;
    let value = String::from_utf8(result.stdout)?;
    let uid = value
        .trim()
        .parse::<u32>()
        .context("invalid launchd user ID")?;
    Ok(format!("gui/{uid}"))
}

async fn launchd_state(target: &str) -> Result<Option<bool>> {
    let result = native(LAUNCHCTL, &["print", target]).await?;
    if !result.status.success() {
        return Ok(None);
    }
    let running = String::from_utf8_lossy(&result.stdout)
        .lines()
        .any(|line| line.trim() == "state = running");
    Ok(Some(running))
}

async fn launchd(action: Action, path: &Path) -> Result<()> {
    let domain = launchd_domain().await?;
    let target = format!("{domain}/{LAUNCHD_NAME}");
    let loaded = launchd_state(&target).await?.is_some();
    if loaded
        && matches!(
            action,
            Action::Install | Action::Uninstall | Action::Restart | Action::Stop
        )
    {
        checked(LAUNCHCTL, &["bootout", &target]).await?;
    }
    match action {
        Action::Install | Action::Start | Action::Restart => {
            if !loaded || !matches!(action, Action::Start) {
                checked(LAUNCHCTL, &["enable", &target]).await?;
                checked(LAUNCHCTL, &["bootstrap", &domain, service_path(path)?]).await?;
            } else {
                checked(LAUNCHCTL, &["kickstart", &target]).await?;
            }
        }
        Action::Uninstall => {
            if path.try_exists()? {
                fs::remove_file(path)?;
            }
        }
        Action::Stop | Action::Status => {}
    }
    Ok(())
}

impl ServiceArgs {
    pub async fn run(self, home: &Home, output: Output) -> Result<()> {
        ensure!(
            matches!(self.action, Action::Install)
                || (self.executor.is_none() && self.labels.is_empty()),
            "--executor and --label apply to service install"
        );
        let platform = Platform::current()?;
        let path = platform.path()?;
        if matches!(self.action, Action::Install) {
            anyhow::ensure!(
                home.credentials()?.is_some(),
                "run kipivo login before installing the service"
            );
            let binary = env::current_exe()?.canonicalize()?;
            ensure!(binary.is_file(), "could not resolve the Kipivo binary");
            let user_home = env::home_dir();
            let content = platform.render(
                &binary,
                home.path(),
                user_home.as_deref(),
                self.executor.as_deref(),
                &self.labels,
            )?;
            let parent = path.parent().context("invalid user service path")?;
            fs::create_dir_all(parent)?;
            let mut file = tempfile::NamedTempFile::new_in(parent)?;
            file.write_all(content.as_bytes())?;
            file.as_file().sync_all()?;
            file.persist(&path)?;
        }
        match platform {
            Platform::Launchd => launchd(self.action, &path).await?,
            Platform::Systemd => systemd(self.action, &path).await?,
        }
        let installed = path.try_exists()?;
        let state = match platform {
            Platform::Launchd => {
                let domain = launchd_domain().await?;
                match launchd_state(&format!("{domain}/{LAUNCHD_NAME}")).await? {
                    Some(true) => "running",
                    Some(false) => "loaded",
                    None => "stopped",
                }
            }
            Platform::Systemd => {
                let status =
                    native("/usr/bin/systemctl", &["--user", "is-active", SYSTEMD_NAME]).await?;
                match String::from_utf8_lossy(&status.stdout).trim() {
                    "active" => "running",
                    "activating" => "starting",
                    "deactivating" => "stopping",
                    "inactive" => "stopped",
                    "failed" => "failed",
                    _ => "unavailable",
                }
            }
        };
        output.show(
            &json!({"installed": installed, "state": state, "path": path}),
            || {
                println!(
                    "Kipivo service: {state} ({})",
                    if installed {
                        "installed"
                    } else {
                        "no service file"
                    }
                );
                println!("{}", path.display());
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_files_encode_paths_and_pass_only_validated_arguments() -> Result<()> {
        let binary = Path::new("/private/Kipivo & Tools/kipivo");
        let home = Path::new("/home/fixture/100%/kipivo");
        let user = Path::new("/Users/dev & ops");
        let labels = vec!["desk-1".into(), "mac".into()];
        let plist = Platform::Launchd.render(binary, home, Some(user), Some("mock"), &labels)?;
        assert!(plist.contains("<string>/private/Kipivo &amp; Tools/kipivo</string>"));
        assert!(plist.contains("<string>--executor</string>\n    <string>mock</string>"));
        assert!(plist.contains("<key>Label</key><string>com.kipivo.daemon</string>"));
        assert!(plist.contains(
            "<key>PATH</key><string>/Users/dev &amp; ops/.local/share/mise/shims:/Users/dev &amp; ops/.local/bin:/Users/dev &amp; ops/.bun/bin:/Users/dev &amp; ops/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>"
        ));
        let fallback = Platform::Launchd.render(
            binary,
            home,
            Some(Path::new("/Users/bad:colon")),
            None,
            &[],
        )?;
        assert!(fallback.contains(
            "<key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>"
        ));
        let systemd = Platform::Systemd.render(
            binary,
            home,
            Some(Path::new("/home/dev%1")),
            Some("mock"),
            &labels,
        )?;
        assert!(systemd.contains("ExecStart=:\"/private/Kipivo & Tools/kipivo\" \"daemon\" \"--executor\" \"mock\" \"--label\" \"desk-1\" \"--label\" \"mac\""));
        assert!(systemd.contains("Environment=\"KIPIVO_HOME=/home/fixture/100%%/kipivo\""));
        assert!(systemd.contains("Environment=\"PATH=/home/dev%%1/.local/share/mise/shims:/home/dev%%1/.local/bin:/home/dev%%1/.bun/bin:/home/dev%%1/.cargo/bin:/usr/local/bin:/usr/bin:/bin\""));
        assert_eq!(quote_systemd("/a/\"x\"\\foo"), "\"/a/\\\"x\\\"\\\\foo\"");
        for platform in [Platform::Launchd, Platform::Systemd] {
            assert!(
                platform
                    .render(binary, home, Some(user), Some("--label"), &labels)
                    .is_err()
            );
            assert!(
                platform
                    .render(binary, home, Some(user), None, &["bad label".into()])
                    .is_err()
            );
            assert!(
                platform
                    .render(Path::new("/a\nkey"), home, Some(user), None, &[])
                    .is_err()
            );
        }
        Ok(())
    }
}
