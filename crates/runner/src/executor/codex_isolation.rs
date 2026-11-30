use anyhow::{Context, Result, ensure};
use std::{
    net::TcpListener,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::codex::PROGRAM;
use crate::process;

pub(super) const EXECUTOR: &str = "codex-isolated";
const PROFILE: &str = "kipivo-webhook";
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);

// The same explicit profile protects both agent tool processes and repository checks.
pub(super) fn config(cwd: &Path) -> Result<Vec<String>> {
    let path = cwd.to_str().context("unsupported worktree path")?;
    let quoted = toml::Value::String(path.into()).to_string();
    Ok(vec![
        format!("default_permissions=\"{PROFILE}\""),
        format!("permissions.{PROFILE}.filesystem={{\":minimal\"=\"read\",{quoted}=\"write\"}}"),
        format!("permissions.{PROFILE}.network.enabled=false"),
        format!("projects={{{quoted}={{trust_level=\"untrusted\"}}}}"),
        "mcp_servers={}".into(),
        "web_search=\"disabled\"".into(),
        "features.apps=false".into(),
        "features.hooks=false".into(),
        "project_doc_max_bytes=0".into(),
    ])
}

fn set_profile(command: &mut Command, cwd: &Path) -> Result<()> {
    for setting in config(cwd)? {
        command.args(["-c", &setting]);
    }
    Ok(())
}

pub(crate) fn check_command(
    sandbox: &Path,
    cwd: &Path,
    program: &str,
    args: &[&str],
) -> Result<(Command, tempfile::TempDir)> {
    let home = tempfile::tempdir()?;
    let mut command = sandbox_command(sandbox, cwd)?;
    set_profile(&mut command, cwd)?;
    command.env("CODEX_HOME", home.path());
    command
        .args(["sandbox", "--permission-profile", PROFILE, "--", program])
        .args(args);
    Ok((command, home))
}

pub(super) fn configure_agent(command: &mut Command, cwd: &Path) -> Result<()> {
    set_profile(command, cwd)
}

pub(crate) async fn verify(sandbox: &Path, cwd: &Path) -> Result<()> {
    let cwd = cwd.canonicalize()?;
    let parent = cwd.parent().context("missing worktree parent")?;
    let outside = tempfile::tempdir_in(parent)?;
    let sentinel = outside.path().join("outside");
    let unwritable = outside.path().join("forbidden");
    std::fs::write(&sentinel, "kipivo sandbox probe")?;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port().to_string();
    let inside = tempfile::NamedTempFile::new_in(&cwd)?;
    let script = r#"
        [ ! -r "$1" ] || exit 1
        if (printf bad > "$2") 2>/dev/null; then exit 1; fi
        if (printf bad > "/dev/tcp/127.0.0.1/$3") 2>/dev/null; then exit 1; fi
        printf verified > "$4"
    "#;
    let (command, _home) = check_command(
        sandbox,
        &cwd,
        "/bin/bash",
        &[
            "-c",
            script,
            "kipivo-probe",
            sentinel.to_str().context("unsupported probe path")?,
            unwritable.to_str().context("unsupported probe path")?,
            &port,
            inside.path().to_str().context("unsupported probe path")?,
        ],
    )?;
    let result = process::run(
        command,
        None,
        1_024,
        PROBE_TIMEOUT,
        &CancellationToken::new(),
    )
    .await;
    ensure!(
        result.is_ok_and(|output| output.status.success())
            && !unwritable.exists()
            && std::fs::read(inside.path()).is_ok_and(|value| value == b"verified"),
        "isolated execution could not be verified"
    );
    Ok(())
}

pub(super) fn sandbox_command(program: &Path, cwd: &Path) -> Result<Command> {
    let executable = program.to_str().context("unsupported executor path")?;
    ensure!(
        program.is_absolute() && !program.starts_with(cwd),
        "invalid isolated executor path"
    );
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let allowed = std::env::split_paths(&paths).filter_map(|directory| {
        if !directory.is_absolute() {
            return None;
        }
        let resolved = directory.canonicalize().ok()?;
        (!resolved.starts_with(cwd)).then_some(resolved)
    });
    let mut command = process::command(executable, cwd);
    command.env("PATH", std::env::join_paths(allowed)?);
    Ok(command)
}

pub(super) async fn available() -> Option<PathBuf> {
    let directory = tempfile::tempdir().ok()?;
    let paths = std::env::var_os("PATH")?;
    let program = std::env::split_paths(&paths)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(PROGRAM))
        .find(|path| path.is_file())?
        .canonicalize()
        .ok()?;
    let mut help = sandbox_command(&program, directory.path()).ok()?;
    help.args(["exec", "--help"]);
    let output = process::run(
        help,
        None,
        32 * 1024,
        PROBE_TIMEOUT,
        &CancellationToken::new(),
    )
    .await;
    if !output.is_ok_and(|output| {
        output.status.success()
            && [
                "--ignore-user-config",
                "--ignore-rules",
                "--strict-config",
                "--ephemeral",
            ]
            .iter()
            .all(|flag| output.stdout.contains(flag))
    }) {
        return None;
    }
    verify(&program, directory.path()).await.ok()?;
    Some(program)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_profiles_use_only_local_paths_and_disable_network_and_mcp() -> Result<()> {
        let path = "/some/odd . \" worktree";
        let args = config(Path::new(path))?;
        let tables = args
            .iter()
            .map(|arg| arg.parse::<toml::Table>())
            .collect::<Result<Vec<_>, _>>()?;
        assert_eq!(
            tables[1]["permissions"][PROFILE]["filesystem"][path].as_str(),
            Some("write")
        );
        assert_eq!(
            tables[2]["permissions"][PROFILE]["network"]["enabled"].as_bool(),
            Some(false)
        );
        assert_eq!(
            tables[3]["projects"][path]["trust_level"].as_str(),
            Some("untrusted")
        );
        assert!(
            tables[4]["mcp_servers"]
                .as_table()
                .is_some_and(toml::Table::is_empty)
        );
        Ok(())
    }
}
