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
        read_once(command("printf example"), None).await.unwrap(),
        b"example"
    );
    assert_eq!(
        read_once(command("printf partial; exit 2"), None).await,
        Err(AgentError::ProcessFailed)
    );
    assert_eq!(
        read_once(command("yes model"), None).await,
        Err(AgentError::EventTooLarge)
    );
}

#[tokio::test]
async fn bundled_provider_settings_round_trip_only_public_metadata() {
    // Standalone Cargo builds have no JavaScript artifact.
    if option_env!("KIPIVO_AGENT_BUNDLE").is_none() && option_env!("KIPIVO_DEV_RUNTIME").is_none() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("profile");
    let invoke = |request| profile_settings(temp.path().into(), root.clone(), request);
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

#[test]
fn search_excludes_match_shared_sensitive_path_contract() {
    let rules: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../apps/desktop/contracts/rules.json"
    ))
    .unwrap();
    assert_eq!(
        rules["promptLimit"].as_u64().unwrap() as usize,
        crate::MAX_PROMPT_CHARS
    );
    let names = rules["sensitivePaths"]["blockedNames"].as_array().unwrap();
    let exts = rules["sensitivePaths"]["blockedExtensions"]
        .as_array()
        .unwrap();
    for name in names {
        let glob = format!("!{}", name.as_str().unwrap());
        assert!(
            tools::SEARCH_EXCLUDES.contains(&glob.as_str()),
            "missing search exclude {glob}"
        );
    }
    for ext in exts {
        let glob = format!("!*.{}", ext.as_str().unwrap());
        assert!(
            tools::SEARCH_EXCLUDES.contains(&glob.as_str()),
            "missing search exclude {glob}"
        );
    }
    assert!(tools::SEARCH_EXCLUDES.contains(&"!.env.*"));
}

#[tokio::test]
#[ignore = "requires staged tools and a local Chromium browser"]
async fn desktop_tools() {
    use crate::ChatAccess;
    use std::{fs, process::Stdio};
    let temp = tempfile::tempdir().unwrap();
    let workspace = temp.path().canonicalize().unwrap().join("project");
    fs::create_dir(&workspace).unwrap();
    fs::write(workspace.join("example.txt"), "first\nFindMe\n").unwrap();
    fs::write(workspace.join(".env"), "FindMe").unwrap();
    fs::write(workspace.join("ignored"), "FindMe").unwrap();
    fs::write(workspace.join(".gitignore"), "ignored\n").unwrap();
    let outside = temp.path().join("private");
    fs::write(&outside, "FindMe").unwrap();
    fs::hard_link(&outside, workspace.join("linked")).unwrap();
    let mut server = Command::new(std::env::var_os("KIPIVO_NODE_BIN").unwrap())
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/process/tool-fixture.mjs"
        ))
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut address = String::new();
    let mut progress = BufReader::new(server.stdout.take().unwrap());
    progress.read_line(&mut address).await.unwrap();
    assert!(address.trim().starts_with("http://127.0.0.1:"));
    let profile = temp.path().join("profile");
    let config = serde_json::json!({
        "type":"save", "name":"fixture", "model":"fixture", "contextWindow":16384,
        "baseUrl":format!("{}/v1",address.trim()), "apiKey":""
    });
    let bytes = profile_settings(
        workspace.clone(),
        profile.clone(),
        config.to_string().into_bytes(),
    )
    .await
    .unwrap();
    let provider = serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()[0]["id"].clone();
    let (job, input) = Launch::Kipivo {
        access: ChatAccess::FullAccess,
    }
    .prepare();
    let sender = input.unwrap();
    let prompt = |id: u32, text: &str| {
        sender
            .try_send(
                serde_json::json!({"id":id, "type":"prompt", "text":text, "provider":provider})
                    .to_string(),
            )
            .unwrap();
    };
    prompt(1, "run fixture");
    let stop = sender.clone();
    let interrupt = tokio::spawn(async move {
        let mut marker = String::new();
        progress.read_line(&mut marker).await.unwrap();
        assert_eq!(marker.trim(), "loading");
        stop.send(r#"{"id":2,"type":"abort"}"#.into())
            .await
            .unwrap();
        (std::time::Instant::now(), progress)
    });
    let (_stop, cancel) = watch::channel(false);
    let mut steps = Vec::new();
    let mut reply = String::new();
    let mut stopped = None;
    let result = tokio::time::timeout(
        Duration::from_secs(65),
        run(workspace, job, Some(profile), cancel, |frame| {
            if let Frame::Stdout { line } = frame {
                assert!(
                    !line.contains("FindMe")
                        && !line.contains("Test page")
                        && !line.contains("127.0.0.1")
                );
                let record = serde_json::from_str::<serde_json::Value>(&line).unwrap();
                match record["type"].as_str().unwrap() {
                    "step" if record["status"] == "succeeded" => {
                        steps.push(record["kind"].as_str().unwrap().to_owned())
                    }
                    "message" | "delta" => reply.push_str(record["text"].as_str().unwrap()),
                    "done" if record["id"] == 1 => {
                        assert_eq!(reply, "done");
                        prompt(2, "interrupt");
                    }
                    "done" if record["id"] == 2 => {
                        stopped = Some(std::time::Instant::now());
                        assert_eq!(record["error"], "STOPPED");
                        prompt(3, "resume");
                    }
                    "done" => return false,
                    _ => {}
                }
            }
            true
        }),
    )
    .await
    .unwrap();
    assert_eq!(result, Err(AgentError::Stopped));
    assert_eq!(reply, "doneresumed");
    assert_eq!(steps, ["search", "browser", "browser", "search"]);
    let (started, mut progress) = interrupt.await.unwrap();
    assert!(stopped.unwrap().duration_since(started) < Duration::from_secs(2));
    let mut marker = String::new();
    tokio::time::timeout(Duration::from_secs(3), progress.read_line(&mut marker))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(marker.trim(), "closed");
}

#[tokio::test]
async fn browser_permissions_are_enforced_before_starting_a_process() {
    use crate::ChatAccess;
    let root = tempfile::tempdir().unwrap();
    for access in [
        ChatAccess::ReadOnly,
        ChatAccess::WorkspaceWrite,
        ChatAccess::FullAccess,
    ] {
        let mut session = tools::Session::new(root.path().to_owned(), access);
        let (requests, receive) = mpsc::channel(2);
        let (replies, mut results) = mpsc::channel(2);
        let host = if access == ChatAccess::FullAccess {
            "*"
        } else {
            "example.com"
        };
        let runner = async move {
            requests
                .send(format!("\x1e1\tbrowser\t{host}\t[]"))
                .await
                .unwrap();
            assert_eq!(results.recv().await.as_deref(), Some("\x1e1\tinvalid\t"));
            requests.send("\x1e2\tclose\t\t".into()).await.unwrap();
            assert_eq!(results.recv().await.as_deref(), Some("\x1e2\tok\t"));
        };
        let (result, ()) = tokio::join!(session.serve(receive, replies), runner);
        result.unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn tool_frames_are_private_and_cannot_be_written_by_the_renderer() {
    use std::process::Stdio;
    for forged in [true, false] {
        let (job, input) = Launch::Kipivo {
            access: crate::ChatAccess::ReadOnly,
        }
        .prepare();
        let input = input.unwrap();
        if forged {
            input.send("\x1e1\tok\t".into()).await.unwrap();
        }
        let mut cmd = Command::new("sh");
        cmd.current_dir(std::env::current_dir().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .args([
                "-c",
                r#"printf '\0361\tbrowser\texample.com\t[]\n'
                IFS= read -r reply
                if [ "$reply" = "$(printf '\0361\tinvalid\t')" ]; then echo denied; fi
                cat >/dev/null"#,
            ]);
        let (_stop, cancel) = watch::channel(false);
        let mut output = Vec::new();
        let result = timeout(
            Duration::from_secs(3),
            execute(cmd, job, cancel, |frame| {
                if let Frame::Stdout { line } = frame {
                    output.push(line);
                    return false;
                }
                true
            }),
        )
        .await
        .unwrap();
        if forged {
            assert_eq!(result, Err(AgentError::ProcessFailed));
            assert!(output.is_empty());
        } else {
            assert_eq!(result, Err(AgentError::Stopped));
            assert_eq!(output, ["denied"]);
        }
    }
}
