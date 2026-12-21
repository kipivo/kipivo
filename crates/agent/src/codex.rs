//! Local, read-only Codex adapter. Process details stay private to this module.
mod executable;
mod turn;

use crate::{AgentError, Event, Provider, Request};
use process_wrap::tokio::{ChildWrapper, CommandWrap, KillOnDrop};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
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
        mut cancel: watch::Receiver<bool>,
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
        if *cancel.borrow() {
            return Err(AgentError::Stopped);
        }
        // Filesystem checks can block on a disconnected project or PATH entry.
        // Only prepare the command here. A dropped lookup must never launch it.
        let directory = directory.to_owned();
        let thread = thread.cloned();
        let cmd = tokio::select! {
            biased;
            _ = cancel.changed() => return Err(AgentError::Stopped),
            prepared = tokio::task::spawn_blocking(move || {
                if !directory.is_dir() {
                    return Err(AgentError::FolderUnavailable);
                }
                executable::command(&directory, thread.as_ref())
            }) => prepared.map_err(|_| AgentError::CodexStartFailed)??,
        };
        run(cmd, prompt, cancel, emit).await
    }
}

async fn run(
    cmd: Command,
    prompt: &str,
    mut cancel: watch::Receiver<bool>,
    emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, AgentError> {
    if *cancel.borrow() {
        return Err(AgentError::Stopped);
    }
    let mut process = ProcessTree::spawn(cmd)?;
    let result = tokio::select! {
        biased;
        _ = cancel.changed() => Err(AgentError::Stopped),
        turn = timeout(Duration::from_secs(600), exchange(process.child.inner_mut(), prompt, emit)) =>
            turn.unwrap_or(Err(AgentError::CodexTimeout)),
    };
    if result.is_ok() {
        process.armed = false;
    } else {
        process.terminate();
        let _ = process.child.inner_mut().wait().await;
    }
    result
}

async fn exchange(
    launcher: &mut dyn ChildWrapper,
    prompt: &str,
    emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, AgentError> {
    let stdin = launcher.stdin().take().ok_or(AgentError::CodexFailed)?;
    let stdout = launcher.stdout().take().ok_or(AgentError::CodexFailed)?;
    // Watch the launcher independently. A worker may inherit stdout and keep
    // it open after a failed launch, so waiting for EOF first can stall cleanup.
    let exit = async {
        let status = launcher.wait().await.map_err(|_| AgentError::CodexFailed)?;
        status
            .success()
            .then_some(())
            .ok_or(AgentError::CodexFailed)
    };
    let (id, ()) = tokio::try_join!(communicate((stdin, stdout), prompt, emit), exit)?;
    Ok(id)
}

async fn communicate(
    (mut stdin, stdout): (ChildStdin, ChildStdout),
    prompt: &str,
    mut emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, AgentError> {
    stdin
        .write_all(prompt.as_bytes())
        .await
        .map_err(|_| AgentError::CodexFailed)?;
    drop(stdin);

    let mut output = BufReader::new(stdout);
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
    turn.finish()
}

// Keep the group or job alive independently of the launcher's exit status.
struct ProcessTree {
    child: Box<dyn ChildWrapper>,
    armed: bool,
}

impl ProcessTree {
    fn spawn(cmd: Command) -> Result<Self, AgentError> {
        let mut command = CommandWrap::from(cmd);
        command.wrap(KillOnDrop);
        #[cfg(unix)]
        command.wrap(process_wrap::tokio::ProcessGroup::leader());
        #[cfg(windows)]
        command
            .wrap(process_wrap::tokio::CreationFlags(0x08000000)) // CREATE_NO_WINDOW
            .wrap(process_wrap::tokio::JobObject);
        Ok(Self {
            child: command.spawn().map_err(|_| AgentError::CodexStartFailed)?,
            armed: true,
        })
    }

    fn terminate(&mut self) {
        if std::mem::take(&mut self.armed) && self.child.start_kill().is_err() {
            let _ = self.child.inner_mut().start_kill();
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        self.terminate();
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
    async fn a_failed_launcher_cannot_leave_a_worker_or_its_pipes_alive() {
        use std::{
            io::Read,
            os::{fd::OwnedFd, unix::net::UnixStream},
            process::Stdio,
        };

        for worker in ["sleep 10 >/dev/null &", "sleep 10 &"] {
            let (mut probe, writer) = UnixStream::pair().unwrap();
            probe
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut cmd = Command::new("sh");
            // Even a complete stream is a failed turn if the launcher fails.
            cmd.args([
                "-c",
                &format!(
                    r#"cat >/dev/null
                echo '{{"type":"thread.started","thread_id":"a1"}}'
                echo '{{"type":"item.completed","item":{{"type":"agent_message","text":"done"}}}}'
                echo '{{"type":"turn.completed"}}'
                {worker}
                exit 1"#
                ),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(OwnedFd::from(writer)));
            let (_stop, cancel) = watch::channel(false);
            let result = timeout(Duration::from_secs(3), run(cmd, "hello", cancel, |_| true)).await;
            assert_eq!(result, Ok(Err(AgentError::CodexFailed)));
            assert!(matches!(probe.read(&mut [0]), Ok(0)), "worker survived");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_successful_launcher_delivers_its_final_message_before_returning() {
        use std::process::Stdio;
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"cat >/dev/null
            echo '{"type":"thread.started","thread_id":"a1"}'
            echo '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}'
            echo '{"type":"turn.completed"}'"#,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
        let (_stop, cancel) = watch::channel(false);
        let mut events = Vec::new();
        let id = run(cmd, "hello", cancel, |event| {
            events.push(event);
            true
        })
        .await
        .unwrap();
        assert_eq!(id, ThreadId("a1".into()));
        assert_eq!(
            events,
            [Event::Message {
                text: "done".into()
            }]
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
            .stderr(Stdio::from(OwnedFd::from(writer)));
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
