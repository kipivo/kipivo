//! A read-only adapter for the local Codex CLI. The desktop host owns thread IDs.
mod executable;
mod protocol;

use std::{path::Path, time::Duration};

pub use protocol::{Event, ThreadId};
use protocol::{FAILED, Turn};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::watch,
    time::timeout,
};

const MAX_EVENT: u64 = 8 * 1024 * 1024;
const STOPPED: &str = "Stopped.";

pub async fn send(
    directory: &Path,
    thread: Option<&ThreadId>,
    prompt: &str,
    cancel: watch::Receiver<bool>,
    emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, &'static str> {
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.chars().count() > 16_000 {
        return Err("Send a message with 1 to 16,000 characters.");
    }
    if !directory.is_dir() {
        return Err("The folder is unavailable. Choose another folder.");
    }
    let mut cmd = executable::command(directory)?;
    if let Some(thread) = thread {
        cmd.args(["resume", &thread.0]);
    }
    // The only user-controlled text is sent over stdin, never as a command or an argument.
    cmd.arg("-");
    run(cmd, prompt, cancel, emit).await
}

async fn run(
    mut cmd: Command,
    prompt: &str,
    mut cancel: watch::Receiver<bool>,
    emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, &'static str> {
    if *cancel.borrow() {
        return Err(STOPPED);
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| "Could not start Codex. Check your local CLI installation.")?;
    let result = tokio::select! {
        biased;
        _ = cancel.changed() => Err(STOPPED),
        turn = timeout(Duration::from_secs(600), exchange(&mut child, prompt, emit)) =>
            turn.unwrap_or(Err("Codex timed out. Try a shorter question.")),
    };
    if result.is_err() {
        terminate(&mut child).await;
    }
    result
}

async fn exchange(
    child: &mut Child,
    prompt: &str,
    mut emit: impl FnMut(Event) -> bool,
) -> Result<ThreadId, &'static str> {
    let mut stdin = child.stdin.take().ok_or(FAILED)?;
    stdin
        .write_all(prompt.as_bytes())
        .await
        .map_err(|_| FAILED)?;
    drop(stdin);

    let mut output = BufReader::new(child.stdout.take().ok_or(FAILED)?);
    let mut turn = Turn::default();
    let mut line = Vec::new();
    loop {
        line.clear();
        let count = (&mut output)
            .take(MAX_EVENT)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| FAILED)?;
        if count == 0 {
            break;
        }
        if count as u64 == MAX_EVENT {
            return Err("Codex returned an oversized event. Try a smaller request.");
        }
        if let Some(event) = turn.parse(&line)?
            && !emit(event)
        {
            return Err(STOPPED);
        }
    }
    if !child.wait().await.map_err(|_| FAILED)?.success() {
        return Err(FAILED);
    }
    turn.finish()
}

async fn terminate(child: &mut Child) {
    // An npm-installed CLI can be a launcher with a native subprocess.
    if let Some(id) = child.id() {
        #[cfg(unix)]
        {
            use nix::{
                sys::signal::{Signal, killpg},
                unistd::Pid,
            };
            let _ = killpg(Pid::from_raw(id as i32), Signal::SIGKILL);
        }
        #[cfg(windows)]
        if let Some(root) = std::env::var_os("SystemRoot") {
            let _ = Command::new(Path::new(&root).join("System32/taskkill.exe"))
                .creation_flags(0x08000000)
                .args(["/F", "/T", "/PID", &id.to_string()])
                .output()
                .await;
        }
    }
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rejects_empty_or_long_prompts_before_launch() {
        let (_stop, cancel) = watch::channel(false);
        for prompt in [" ".to_string(), "x".repeat(16_001)] {
            let result = send(Path::new("."), None, &prompt, cancel.clone(), |_| true).await;
            assert!(result.unwrap_err().starts_with("Send a message"));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_terminates_a_running_process_group() {
        use std::process::Stdio;
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "cat >/dev/null; sleep 30"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true);
        let (stop, cancel) = watch::channel(false);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            stop.send(true).unwrap();
        });
        assert_eq!(
            timeout(Duration::from_secs(3), run(cmd, "hello", cancel, |_| true))
                .await
                .unwrap(),
            Err(STOPPED)
        );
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
            let id = send(
                dir.path(),
                thread.as_ref(),
                prompt,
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
