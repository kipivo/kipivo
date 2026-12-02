use anyhow::{Context, Result, ensure};
use rustix::process::{Pid, Signal, geteuid, kill_process_group};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
pub(crate) struct Output<T = String> {
    pub(crate) status: ExitStatus,
    pub(crate) stdout: T,
    pub(crate) stderr: String,
    pub(crate) truncated: bool,
    pub(crate) stdout_truncated: bool,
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

struct SandboxWorker {
    uid: u32,
    gid: u32,
    home: PathBuf,
    worktrees: PathBuf,
}

static SANDBOX_WORKER: OnceLock<SandboxWorker> = OnceLock::new();

pub(crate) fn configure_sandbox_worker() -> Result<()> {
    if std::env::var("KIPIVO_RUNNER_KIND").as_deref() != Ok("sandbox") {
        return Ok(());
    }
    let uid = std::env::var("KIPIVO_EXECUTOR_UID")?.parse::<u32>()?;
    let gid = std::env::var("KIPIVO_EXECUTOR_GID")?.parse::<u32>()?;
    let home = PathBuf::from(std::env::var("KIPIVO_EXECUTOR_HOME")?);
    let worktrees = PathBuf::from(std::env::var("KIPIVO_WORKTREES")?);
    ensure!(
        geteuid().is_root()
            && uid != 0
            && gid != 0
            && home.is_absolute()
            && worktrees.starts_with(&home)
            && worktrees != home,
        "invalid Sandbox executor identity or paths"
    );
    let _ = SANDBOX_WORKER.set(SandboxWorker {
        uid,
        gid,
        home,
        worktrees,
    });
    Ok(())
}

pub(crate) fn sandbox_worktrees() -> Option<&'static Path> {
    SANDBOX_WORKER
        .get()
        .map(|worker| worker.worktrees.as_path())
}

pub(crate) fn sandbox_executor_group() -> Option<u32> {
    SANDBOX_WORKER.get().map(|worker| worker.gid)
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
    if let Some(worker) = SANDBOX_WORKER.get() {
        command
            .gid(worker.gid)
            .uid(worker.uid)
            .env("HOME", &worker.home)
            .env("USER", "kipivo-executor")
            .env("LOGNAME", "kipivo-executor");
    }
    command
}

fn spawn(command: &mut Command) -> Result<(Group, Child)> {
    let child = command
        .process_group(0)
        .kill_on_drop(true)
        .spawn()
        .context("could not spawn process")?;
    let pid = child.id().context("a spawned child has no PID")?;
    let group = Group(Pid::from_raw(pid as i32).context("invalid child PID")?);
    Ok((group, child))
}

pub(crate) async fn run_stdio<T>(
    mut command: Command,
    timeout: Duration,
    cancel_reply_grace: Duration,
    cancel: &CancellationToken,
    exchange: impl AsyncFnOnce(ChildStdin, ChildStdout) -> Result<T>,
) -> Result<T, ProcessError> {
    if cancel.is_cancelled() {
        return Err(ProcessError::Cancelled);
    }
    // ACP stderr is diagnostic only. Discard it instead of retaining or forwarding secrets.
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let (group, mut child) = spawn(&mut command).map_err(ProcessError::Io)?;
    let input = child.stdin.take().expect("piped stdin");
    let output = child.stdout.take().expect("piped stdout");
    let exchange = exchange(input, output);
    tokio::pin!(exchange);
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => {
            // Give an exchange that handles cancellation a bounded window to reply.
            if !cancel_reply_grace.is_zero() {
                let _ = tokio::time::timeout(cancel_reply_grace, &mut exchange).await;
            }
            Err(ProcessError::Cancelled)
        }
        result = tokio::time::timeout(timeout, &mut exchange) => match result {
            Ok(result) => result.map_err(ProcessError::Io),
            Err(_) => Err(ProcessError::Timeout),
        },
    };
    drop(group);
    let _ = child.wait().await;
    result
}

pub(crate) async fn run(
    command: Command,
    input: Option<String>,
    limit: usize,
    timeout: Duration,
    cancel: &CancellationToken,
) -> std::result::Result<Output, ProcessError> {
    let raw = run_bytes(command, input, limit, timeout, cancel).await?;
    Ok(Output {
        status: raw.status,
        stdout: decode_output(raw.stdout, raw.stdout_truncated),
        stderr: raw.stderr,
        truncated: raw.truncated,
        stdout_truncated: raw.stdout_truncated,
    })
}

pub(crate) async fn run_bytes(
    mut command: Command,
    input: Option<String>,
    limit: usize,
    timeout: Duration,
    cancel: &CancellationToken,
) -> std::result::Result<Output<Vec<u8>>, ProcessError> {
    if cancel.is_cancelled() {
        return Err(ProcessError::Cancelled);
    }
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (group, mut child) = spawn(&mut command).map_err(ProcessError::Io)?;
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
            stderr: decode_output(stderr, err_trimmed),
            truncated: out_trimmed || err_trimmed,
            stdout_truncated: out_trimmed,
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
) -> std::io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    let mut trimmed = false;
    let mut chunk = vec![0; 8192];
    loop {
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        let retain = read.min(limit - bytes.len());
        bytes.extend_from_slice(&chunk[..retain]);
        trimmed |= retain < read;
    }
    Ok((bytes, trimmed))
}

fn decode_output(mut bytes: Vec<u8>, trimmed: bool) -> String {
    if trimmed
        && let Err(error) = std::str::from_utf8(&bytes)
        && error.error_len().is_none()
    {
        bytes.truncate(error.valid_up_to());
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

pub(crate) fn complete<T>(
    result: std::result::Result<Output<T>, ProcessError>,
) -> Result<Output<T>> {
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

    mod noisy;

    #[tokio::test]
    async fn timeout_kills_the_child_and_its_process_group() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut shell = command("/bin/sh", dir.path());
        shell.args([
            "-c",
            "(while [ ! -f release ]; do sleep 0.02; done; touch escaped) & touch started; wait",
        ]);
        let result = run(
            shell,
            None,
            128,
            Duration::from_millis(400),
            &CancellationToken::new(),
        )
        .await;
        // Release the probe only after the timeout result. A surviving descendant can now write.
        std::fs::write(dir.path().join("release"), "")?;
        assert!(matches!(result, Err(ProcessError::Timeout)));
        assert!(dir.path().join("started").is_file());
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(!dir.path().join("escaped").exists());
        Ok(())
    }

    #[tokio::test]
    async fn cancelling_stdio_allows_a_bounded_reply_and_kills_background_processes() -> Result<()>
    {
        let dir = tempfile::tempdir()?;
        let mut shell = command("/bin/sh", dir.path());
        shell.args([
            "-c",
            "read request; (while [ ! -f release ]; do sleep 0.02; done; touch escaped) & printf '%s\\n' \"$request\"; wait",
        ]);
        let cancel = CancellationToken::new();
        let triggered = cancel.clone();
        let (replied, reply_seen) = tokio::sync::oneshot::channel();
        let result = run_stdio(
            shell,
            Duration::from_secs(2),
            Duration::from_millis(100),
            &cancel,
            async |mut stdin, stdout| {
                use tokio::io::{AsyncBufReadExt, BufReader};
                stdin.write_all(b"test request\n").await?;
                let mut response = String::new();
                BufReader::new(stdout).read_line(&mut response).await?;
                anyhow::ensure!(
                    response == "test request\n",
                    "fixture did not echo its input"
                );
                triggered.cancel();
                tokio::task::yield_now().await;
                let _ = replied.send(());
                std::future::pending::<Result<()>>().await
            },
        )
        .await;
        std::fs::write(dir.path().join("release"), "")?;
        assert!(matches!(result, Err(ProcessError::Cancelled)));
        reply_seen.await?;
        tokio::time::sleep(Duration::from_millis(1100)).await;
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
