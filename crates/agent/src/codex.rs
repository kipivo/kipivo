//! Local, read-only Codex adapter. Process details stay private to this module.
mod executable;
mod turn;

use crate::{AgentError, Event, Provider, Request};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::watch,
    time::timeout,
};
use turn::Turn;

const MAX_EVENT: u64 = 8 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct ThreadId(String);

pub struct Codex;

impl Provider for Codex {
    type Thread = ThreadId;

    async fn send(
        &self,
        request: Request<'_, Self::Thread>,
        cancel: watch::Receiver<bool>,
        emit: impl FnMut(Event) -> bool + Send,
    ) -> Result<ThreadId, AgentError> {
        let Request {
            directory,
            thread,
            prompt,
        } = request;
        let prompt = prompt.trim();
        if prompt.is_empty() || prompt.chars().count() > 16_000 {
            return Err(AgentError::InvalidPrompt);
        }
        if !directory.is_dir() {
            return Err(AgentError::FolderUnavailable);
        }
        let cmd = executable::command(directory, thread)?;
        run(cmd, prompt, cancel, emit).await
    }
}

async fn run(
    mut cmd: Command,
    prompt: &str,
    mut cancel: watch::Receiver<bool>,
    emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, AgentError> {
    if *cancel.borrow() {
        return Err(AgentError::Stopped);
    }
    let mut process = ProcessGroup {
        child: cmd.spawn().map_err(|_| AgentError::CodexStartFailed)?,
    };
    let result = tokio::select! {
        biased;
        _ = cancel.changed() => Err(AgentError::Stopped),
        turn = timeout(Duration::from_secs(600), exchange(&mut process.child, prompt, emit)) =>
            turn.unwrap_or(Err(AgentError::CodexTimeout)),
    };
    if result.is_err() {
        process.terminate().await;
    }
    result
}

async fn exchange(
    child: &mut Child,
    prompt: &str,
    mut emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, AgentError> {
    let mut stdin = child.stdin.take().ok_or(AgentError::CodexFailed)?;
    stdin
        .write_all(prompt.as_bytes())
        .await
        .map_err(|_| AgentError::CodexFailed)?;
    drop(stdin);

    let mut output = BufReader::new(child.stdout.take().ok_or(AgentError::CodexFailed)?);
    let mut turn = Turn::default();
    let mut line = Vec::new();
    loop {
        line.clear();
        let count = (&mut output)
            .take(MAX_EVENT)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| AgentError::CodexFailed)?;
        if count == 0 {
            break;
        }
        if count as u64 == MAX_EVENT {
            return Err(AgentError::CodexEventTooLarge);
        }
        if let Some(event) = turn.parse(&line)?
            && !emit(event)
        {
            return Err(AgentError::Stopped);
        }
    }
    let status = child.wait().await.map_err(|_| AgentError::CodexFailed)?;
    if !status.success() {
        return Err(AgentError::CodexFailed);
    }
    turn.finish()
}

// An npm-installed CLI can be a launcher. Tokio's kill_on_drop only covers
// the direct child, so an interrupted future must also stop its descendants.
struct ProcessGroup {
    child: Child,
}

impl ProcessGroup {
    #[cfg(unix)]
    fn kill_group(&self) {
        use nix::{
            sys::signal::{Signal, killpg},
            unistd::Pid,
        };
        if let Some(id) = self.child.id() {
            let _ = killpg(Pid::from_raw(id as i32), Signal::SIGKILL);
        }
    }

    #[cfg(windows)]
    fn taskkill(&self) -> Option<std::process::Command> {
        use std::os::windows::process::CommandExt;
        let id = self.child.id()?;
        let root = std::env::var_os("SystemRoot")?;
        let mut cmd =
            std::process::Command::new(std::path::Path::new(&root).join("System32/taskkill.exe"));
        cmd.creation_flags(0x08000000)
            .args(["/F", "/T", "/PID", &id.to_string()]);
        Some(cmd)
    }

    async fn terminate(&mut self) {
        #[cfg(unix)]
        self.kill_group();
        #[cfg(windows)]
        if let Some(cmd) = self.taskkill() {
            let _ = Command::from(cmd).output().await;
        }
        let _ = self.child.kill().await;
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        // A completed wait clears the child ID. Only an interrupted turn
        // needs this fallback, which must run before the launcher is dropped.
        #[cfg(unix)]
        self.kill_group();
        #[cfg(windows)]
        if let Some(mut cmd) = self.taskkill() {
            let _ = cmd.output();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[tokio::test]
    async fn rejects_empty_or_long_prompts_before_launch() {
        let (_stop, cancel) = watch::channel(false);
        for prompt in [" ".to_string(), "x".repeat(16_001)] {
            let result = Codex
                .send(
                    Request {
                        directory: Path::new("."),
                        thread: None,
                        prompt: &prompt,
                    },
                    cancel.clone(),
                    |_| true,
                )
                .await;
            assert_eq!(result, Err(AgentError::InvalidPrompt));
        }
    }

    #[tokio::test]
    async fn invalid_resources_return_codes_without_paths() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        let (_stop, cancel) = watch::channel(false);
        assert_eq!(
            Codex
                .send(
                    Request {
                        directory: &missing,
                        thread: None,
                        prompt: "hello"
                    },
                    cancel.clone(),
                    |_| true
                )
                .await,
            Err(AgentError::FolderUnavailable)
        );
        // Reject before exec. Under emulation a missing file may instead fail in the child.
        let invalid = Command::new("invalid\0executable");
        assert_eq!(
            run(invalid, "hello", cancel, |_| true).await,
            Err(AgentError::CodexStartFailed)
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_and_task_abort_both_terminate_the_launcher_and_its_worker() {
        use std::{
            io::Read,
            os::{fd::OwnedFd, unix::net::UnixStream},
            process::Stdio,
        };

        for abort in [false, true] {
            // Both the launcher and its worker inherit stderr. EOF proves that
            // neither process survived, even when the task never returns.
            let (mut probe, writer) = UnixStream::pair().unwrap();
            probe
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut cmd = Command::new("sh");
            cmd.args([
                "-c",
                r#"cat >/dev/null
                sleep 10 &
                echo '{"type":"item.started","item":{"type":"command_execution"}}'
                wait"#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(OwnedFd::from(writer)))
            .process_group(0)
            .kill_on_drop(true);
            let (stop, cancel) = watch::channel(false);
            let (started, mut ready) = watch::channel(false);
            let task = tokio::spawn(run(cmd, "hello", cancel, move |_| {
                started.send(true).is_ok()
            }));
            timeout(Duration::from_secs(3), ready.changed())
                .await
                .unwrap()
                .unwrap();
            if abort {
                task.abort();
                assert!(task.await.unwrap_err().is_cancelled());
            } else {
                stop.send(true).unwrap();
                assert_eq!(
                    timeout(Duration::from_secs(3), task)
                        .await
                        .unwrap()
                        .unwrap(),
                    Err(AgentError::Stopped)
                );
            }
            assert!(
                matches!(probe.read(&mut [0]), Ok(0)),
                "worker survived, abort={abort}"
            );
        }
    }

    #[tokio::test]
    #[ignore = "uses an authenticated local Codex CLI and two model requests"]
    async fn live_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let source = "export const sum = (x: number, y: number) => x + y + 3;";
        let file = dir.path().join("sum.ts");
        std::fs::write(&file, source).unwrap();
        let (_stop, cancel) = watch::channel(false);
        let mut thread = None;
        for (prompt, expected) in [
            (
                "Read sum.ts and calculate sum(2, 6). Reply with the integer only.",
                "11",
            ),
            (
                "Subtract 2 from your previous answer. Reply with the integer only.",
                "9",
            ),
        ] {
            let mut answer = String::new();
            let id = Codex
                .send(
                    Request {
                        directory: dir.path(),
                        thread: thread.as_ref(),
                        prompt,
                    },
                    cancel.clone(),
                    |event| {
                        if let Event::Message { text } = event {
                            answer = text;
                        }
                        true
                    },
                )
                .await
                .unwrap();
            if let Some(previous) = thread {
                assert_eq!(id, previous);
            }
            thread = Some(id);
            assert_eq!(answer, expected);
        }
        assert_eq!(std::fs::read_to_string(&file).unwrap(), source);
    }
}
