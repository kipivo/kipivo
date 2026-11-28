use anyhow::{Context, Result};
use rustix::process::{Pid, Signal, kill_process_group};
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
pub(crate) struct Output {
    pub(crate) status: ExitStatus,
    pub(crate) stdout: String,
    pub(crate) stderr: String,
    pub(crate) truncated: bool,
}

#[derive(Debug)]
pub(crate) enum ProcessError {
    Timeout,
    Cancelled,
    Io(anyhow::Error),
}

struct Group(Pid);
impl Drop for Group {
    fn drop(&mut self) {
        let _ = kill_process_group(self.0, Signal::KILL);
    }
}

pub(crate) fn command(program: &str, path: &Path) -> Command {
    let mut command = Command::new(program);
    command.current_dir(path).env_clear();
    for key in [
        "PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command
}

pub(crate) async fn run(
    mut command: Command,
    input: Option<String>,
    limit: usize,
    timeout: Duration,
    cancel: &CancellationToken,
) -> std::result::Result<Output, ProcessError> {
    if cancel.is_cancelled() {
        return Err(ProcessError::Cancelled);
    }
    let mut child = command
        .process_group(0)
        .kill_on_drop(true)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("could not spawn process")
        .map_err(ProcessError::Io)?;
    let group = Group(
        Pid::from_raw(child.id().expect("a spawned child has a PID") as i32)
            .expect("a child PID is positive"),
    );
    let (stdin, stdout, stderr) = (
        child.stdin.take(),
        child.stdout.take().unwrap(),
        child.stderr.take().unwrap(),
    );
    let collect = async {
        let write_input = async {
            if let (Some(contents), Some(mut writer)) = (input, stdin) {
                match writer.write_all(contents.as_bytes()).await {
                    Err(error) if error.kind() != std::io::ErrorKind::BrokenPipe => {
                        return Err(error);
                    }
                    _ => {}
                }
            }
            Ok(())
        };
        let (status, (stdout, out_trimmed), (stderr, err_trimmed), ()) = tokio::try_join!(
            child.wait(),
            read_bounded(stdout, limit),
            read_bounded(stderr, limit),
            write_input,
        )?;
        Ok(Output {
            status,
            stdout,
            stderr,
            truncated: out_trimmed || err_trimmed,
        })
    };
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(ProcessError::Cancelled),
        result = tokio::time::timeout(timeout, collect) => match result {
            Ok(result) => result.map_err(ProcessError::Io),
            Err(_) => Err(ProcessError::Timeout),
        },
    };
    drop(group);
    let _ = child.wait().await;
    result
}

async fn read_bounded(
    mut reader: impl AsyncRead + Unpin,
    limit: usize,
) -> std::io::Result<(String, bool)> {
    let mut bytes = Vec::new();
    let mut trimmed = false;
    let mut chunk = [0; 8192];
    loop {
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        let retain = read.min(limit - bytes.len());
        bytes.extend_from_slice(&chunk[..retain]);
        trimmed |= retain < read;
    }
    if trimmed
        && let Err(error) = std::str::from_utf8(&bytes)
        && error.error_len().is_none()
    {
        bytes.truncate(error.valid_up_to());
    }
    Ok((String::from_utf8_lossy(&bytes).into_owned(), trimmed))
}

pub(crate) fn complete(result: std::result::Result<Output, ProcessError>) -> Result<Output> {
    match result {
        Ok(output) if output.status.success() => Ok(output),
        Ok(output) => anyhow::bail!(
            "process exited with {}: {}",
            output.status,
            output.stderr.trim()
        ),
        Err(ProcessError::Timeout) => anyhow::bail!("process timed out"),
        Err(ProcessError::Cancelled) => anyhow::bail!("process cancelled"),
        Err(ProcessError::Io(error)) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn timeout_kills_the_child_and_its_process_group() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut shell = command("/bin/sh", dir.path());
        shell.args(["-c", "(sleep 1; touch escaped) & touch started; wait"]);
        let result = run(
            shell,
            None,
            128,
            Duration::from_millis(400),
            &CancellationToken::new(),
        )
        .await;
        assert!(matches!(result, Err(ProcessError::Timeout)));
        assert!(dir.path().join("started").is_file());
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(!dir.path().join("escaped").exists());
        Ok(())
    }

    #[tokio::test]
    async fn truncates_output_and_uses_only_allowed_environment() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut shell = command("/bin/sh", dir.path());
        let configured = shell
            .as_std()
            .get_envs()
            .map(|(key, _)| key.to_string_lossy())
            .collect::<Vec<_>>();
        assert!(configured.iter().all(|key| {
            [
                "PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL",
            ]
            .contains(&key.as_ref())
        }));
        shell.args(["-c", "printf 'abcdé'; printf '123456789' >&2"]);
        let result = complete(
            run(
                shell,
                None,
                5,
                Duration::from_secs(2),
                &CancellationToken::new(),
            )
            .await,
        )?;
        assert_eq!(result.stdout, "abcd");
        assert_eq!(result.stderr, "12345");
        assert!(result.truncated);
        Ok(())
    }
}
