use super::*;
use crate::Launch;
#[cfg(unix)]
use tokio::time::timeout;

fn codex_job(prompt: &str) -> Job {
    Launch::Codex {
        model: None,
        prompt: prompt.into(),
        resume: None,
        access: crate::ChatAccess::ReadOnly,
    }
    .prepare()
    .0
}

#[tokio::test]
async fn rejects_empty_or_long_prompts_before_launch() {
    let (_stop, cancel) = watch::channel(false);
    for prompt in [" ".to_string(), "x".repeat(16_001)] {
        let result = run(".".into(), codex_job(&prompt), None, cancel.clone(), |_| {
            true
        })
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
        run(missing, codex_job("hello"), None, cancel.clone(), |_| true).await,
        Err(AgentError::FolderUnavailable)
    );
    // Reject before exec. Under emulation a missing file may instead fail in the child.
    let invalid = Command::new("invalid\0executable");
    assert_eq!(
        execute(invalid, codex_job("hello"), cancel, |_| true).await,
        Err(AgentError::ProcessStartFailed)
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
        cmd.args(["-c", &format!("cat >/dev/null; echo done; {worker} exit 1")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(OwnedFd::from(writer)));
        let (_stop, cancel) = watch::channel(false);
        let result = timeout(
            Duration::from_secs(3),
            execute(cmd, codex_job("hello"), cancel, |_| true),
        )
        .await;
        assert_eq!(result, Ok(Err(AgentError::ProcessFailed)));
        // SIGCHLD can interrupt a timed read while another process test exits.
        // read_to_end retries EINTR and still requires EOF with zero bytes.
        assert!(
            matches!(probe.read_to_end(&mut Vec::new()), Ok(0)),
            "worker survived"
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn one_shot_writes_to_eof_and_drains_raw_utf8_lines_on_exit() {
    use std::process::Stdio;
    let mut cmd = Command::new("sh");
    cmd.args(["-c", r#"cat; printf '\r\n\n  你好  '"#])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let (_stop, cancel) = watch::channel(false);
    let mut frames = Vec::new();
    let child = execute(cmd, codex_job("plain text"), cancel, |event| {
        frames.push(event);
        true
    });
    timeout(Duration::from_secs(3), child)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        frames,
        ["plain text", "", "  你好  "].map(|line| Frame::Stdout { line: line.into() })
    );
}

#[cfg(unix)]
#[tokio::test]
async fn rejects_oversized_or_invalid_utf8_without_forwarding_partial_lines() {
    use std::process::Stdio;
    for (output, error) in [
        (r"printf '\377\n'", AgentError::ProcessFailed),
        ("head -c 8388608 /dev/zero", AgentError::EventTooLarge),
    ] {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", &format!("cat >/dev/null; {output}")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let (_stop, cancel) = watch::channel(false);
        let result = execute(cmd, codex_job("test"), cancel, |_| {
            panic!("invalid frame forwarded")
        })
        .await;
        assert_eq!(result, Err(error));
    }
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
                echo started
                wait"#,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::from(OwnedFd::from(writer)));
        let (stop, cancel) = watch::channel(false);
        let (started, mut ready) = watch::channel(false);
        let task = tokio::spawn(execute(cmd, codex_job("hello"), cancel, move |_| {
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
            matches!(probe.read_to_end(&mut Vec::new()), Ok(0)),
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
        let mut id = None;
        let (job, _) = Launch::Codex {
            model: None,
            prompt: prompt.into(),
            resume: thread.clone(),
            access: crate::ChatAccess::ReadOnly,
        }
        .prepare();
        run(
            dir.path().to_path_buf(),
            job,
            None,
            cancel.clone(),
            |frame| {
                let Frame::Stdout { line } = frame else {
                    return false;
                };
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                    return false;
                };
                if value["type"] == "thread.started" {
                    id = value["thread_id"].as_str().map(str::to_owned);
                }
                if value["type"] == "item.completed" && value["item"]["type"] == "agent_message" {
                    answer = value["item"]["text"]
                        .as_str()
                        .unwrap_or_default()
                        .trim()
                        .to_owned();
                }
                true
            },
        )
        .await
        .unwrap();
        assert!(id.is_some() && (thread.is_none() || id == thread));
        thread = id;
        assert!(answer == expected, "unexpected live reply");
    }
    assert_eq!(std::fs::read_to_string(&file).unwrap(), source);
}

#[cfg(unix)]
#[tokio::test]
async fn duplex_stdio_exchanges_opaque_lines_until_stopped() {
    for launch in [
        Launch::Kipivo {
            access: crate::ChatAccess::ReadOnly,
        },
        Launch::Pi {
            access: crate::ChatAccess::ReadOnly,
        },
        Launch::External {},
    ] {
        check_duplex(launch).await;
    }
}

#[cfg(unix)]
async fn check_duplex(launch: Launch) {
    use std::process::Stdio;
    use tokio::sync::mpsc;

    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().canonicalize().unwrap();
    let mut cmd = Command::new("cat");
    cmd.current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let (job, input) = launch.prepare();
    let input = input.unwrap();
    let (stop, cancel) = watch::channel(false);
    let (tx, mut rx) = mpsc::unbounded_channel();
    let child = tokio::spawn(execute(cmd, job, cancel, move |frame| {
        tx.send(frame).is_ok()
    }));
    let exchange = async {
        assert_eq!(
            rx.recv().await,
            Some(Frame::Ready {
                cwd: cwd.to_str().unwrap().into()
            })
        );
        for line in ["not json".to_owned(), "x".repeat(128 * 1024)] {
            input.send(line.clone()).await.unwrap();
            assert_eq!(rx.recv().await, Some(Frame::Stdout { line }));
        }
        stop.send(true).unwrap();
        assert_eq!(child.await.unwrap(), Err(AgentError::Stopped));
    };
    timeout(Duration::from_secs(5), exchange).await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn catalog_output_is_bounded_and_requires_a_clean_exit() {
    use std::process::Stdio;
    let command = |script: &str| {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped());
        cmd
    };
    assert_eq!(
        read_catalog(command("printf example"), None).await.unwrap(),
        b"example"
    );
    assert_eq!(
        read_catalog(command("printf partial; exit 2"), None).await,
        Err(AgentError::ProcessFailed)
    );
    assert_eq!(
        read_catalog(command("yes model"), None).await,
        Err(AgentError::EventTooLarge)
    );
}

#[tokio::test]
async fn bundled_provider_settings_round_trip_only_public_metadata() {
    // Standalone cargo builds have no JavaScript artifact. Desktop checks embed it.
    if option_env!("KIPIVO_AGENT_BUNDLE").is_none() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("profile");
    let invoke = |request| provider_settings(temp.path().into(), root.clone(), request);
    let list = br#"{"type":"list"}"#;
    assert_eq!(invoke(list.to_vec()).await.unwrap(), b"[]");
    let save = serde_json::json!({
        "type": "save", "name": "fixture", "model": "example",
        "baseUrl": "https://model.example.test/v1", "contextWindow": 8192,
        "apiKey": "synthetic"
    });
    let reply = invoke(serde_json::to_vec(&save).unwrap()).await.unwrap();
    let public: serde_json::Value = serde_json::from_slice(&reply).unwrap();
    assert_eq!(public[0]["hasKey"], true);
    assert_eq!(public[0]["model"], "example");
    assert!(public[0].get("apiKey").is_none());
    let stored = invoke(list.to_vec()).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&stored).unwrap(),
        public
    );
    let remove = serde_json::json!({ "type": "remove", "id": public[0]["id"] });
    let result = invoke(serde_json::to_vec(&remove).unwrap()).await.unwrap();
    assert_eq!(result, b"[]");
}
