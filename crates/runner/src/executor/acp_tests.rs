use super::*;
use crate::{
    approvals::Approvals,
    executor::{file, text, tool},
    spool::Spool,
};
use std::collections::HashSet;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::{
    io::{DuplexStream, duplex, split},
    sync::{Notify, oneshot},
};

const TURN: &str = include_str!("../../tests/fixtures/acp-turn.jsonl");

struct Transcript {
    peer: BufReader<DuplexStream>,
    frames: std::str::Lines<'static>,
}

impl Transcript {
    async fn read(&mut self) -> Result<Value> {
        let mut line = String::new();
        ensure!(
            self.peer.read_line(&mut line).await? > 0,
            "runner closed stream"
        );
        Ok(serde_json::from_str(&line)?)
    }

    async fn replay(&mut self) -> Result<()> {
        let frame = self.frames.next().context("transcript exhausted")?;
        self.peer.write_all(frame.as_bytes()).await?;
        self.peer.write_all(b"\n").await?;
        Ok(())
    }
}

#[tokio::test]
async fn recorded_turn_spools_and_notifies_before_the_prompt_response() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let spool_path = dir.path().join("events.jsonl");
    let events = Events {
        spool: Arc::new(Mutex::new(Spool::open(spool_path.clone())?)),
        ready: Arc::new(Notify::new()),
        terminal: Default::default(),
    };
    let (client, mock) = duplex(4096);
    let (receiver, sender) = split(client);
    let (streamed, timeline) = oneshot::channel();
    let (finish, continue_turn) = oneshot::channel();
    let agent = tokio::spawn(async move {
        let mut transcript = Transcript {
            peer: BufReader::new(mock),
            frames: TURN.lines(),
        };
        for (id, method, params) in [
            (
                0,
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"kipivo","version":crate::version()}}),
            ),
            (
                1,
                "session/new",
                json!({"cwd":"/recorded/worktree","mcpServers":[]}),
            ),
            (
                2,
                "session/set_config_option",
                json!({"sessionId":"recorded-session","configId":"model","value":"recorded-model"}),
            ),
            (
                3,
                "session/prompt",
                json!({"sessionId":"recorded-session","prompt":[{"type":"text","text":"Update docs\n\nReview feedback:\nMention tests"}]}),
            ),
        ] {
            assert_eq!(
                transcript.read().await?,
                json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
            );
            if id < 3 {
                transcript.replay().await?;
            }
        }
        for _ in 0..10 {
            transcript.replay().await?;
        }
        assert_eq!(
            transcript.read().await?,
            json!({"jsonrpc":"2.0","id":"permission-1","result":{"outcome":{"outcome":"cancelled"}}})
        );
        transcript.replay().await?;
        assert_eq!(
            transcript.read().await?,
            json!({"jsonrpc":"2.0","id":"unsupported-1","error":{"code":-32601,"message":"Method not found"}})
        );
        streamed.send(()).expect("test is waiting for progress");
        continue_turn.await?;
        transcript.replay().await?;
        assert!(transcript.frames.next().is_none());
        Ok::<_, anyhow::Error>(())
    });
    let rpc = Rpc::new(sender, receiver);
    let worker = tokio::spawn(rpc.execute(
        Task {
            cwd: PathBuf::from("/recorded/worktree"),
            prompt: "Update docs".into(),
            feedback: Some("Mention tests".into()),
            model: Some("recorded-model".into()),
            attachment_directory: None,
            profile: None,
            isolation_program: None,
            flow_mode: Default::default(),
            inputs: tokio::sync::mpsc::unbounded_channel().1,
        },
        events.clone(),
        Approvals::default().port(
            "018f47ca-d1b0-7ec0-81a2-111111111111".into(),
            CancellationToken::new(),
        ),
    ));
    tokio::time::timeout(Duration::from_secs(2), timeline).await??;
    tokio::time::timeout(Duration::from_secs(2), events.ready.notified()).await?;
    assert!(!worker.is_finished());
    let persisted = Spool::open(spool_path)?.after(0);
    let actual = persisted
        .iter()
        .map(|event| (event.kind.as_str(), event.payload.clone()))
        .collect::<Vec<_>>();
    assert_eq!(
        actual,
        vec![
            (
                "agent.thought",
                json!({"text":"Inspect the requested file."})
            ),
            (
                "tool.started",
                json!({"toolCallId":"call-1","title":"Update README","status":"pending"})
            ),
            (
                "tool.completed",
                json!({"toolCallId":"call-1","title":"Update README","status":"completed","detail":"Wrote changes."})
            ),
            (
                "file.changed",
                json!({"path":"README.md","operation":"modified"})
            ),
            (
                "file.changed",
                json!({"path":"added.txt","operation":"created"})
            ),
            (
                "tool.started",
                json!({"toolCallId":"call-2","title":"Read existing file"})
            ),
            (
                "tool.completed",
                json!({"toolCallId":"call-2","title":"Read existing file","status":"completed"})
            ),
            ("agent.message", json!({"text":"Updated "})),
            ("agent.message", json!({"text":"README."})),
        ]
    );
    finish.send(()).expect("mock is waiting for test");
    assert_eq!(worker.await??, "Updated README.");
    agent.await??;
    Ok(())
}

#[tokio::test]
async fn rejects_a_response_with_the_wrong_id_and_unbounded_frames() -> Result<()> {
    let (client, mut agent) = duplex(4096);
    let (reader, writer) = split(client);
    agent
        .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":1}}\n")
        .await?;
    let error = Rpc::new(writer, reader).initialize().await.unwrap_err();
    assert!(error.to_string().contains("unexpected ACP response id"));

    let (client, mut agent) = duplex(4096);
    let (reader, writer) = split(client);
    let output = tokio::spawn(async move { agent.write_all(&vec![b' '; MAX_FRAME + 1]).await });
    let error = Rpc::new(writer, reader).initialize().await.unwrap_err();
    assert!(error.to_string().contains("oversized or unterminated"));
    output.await??;
    Ok(())
}

#[test]
fn bounds_escaped_unicode_and_removes_nul() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let events = Events {
        spool: Arc::new(Mutex::new(Spool::open(dir.path().join("events.jsonl"))?)),
        ready: Arc::new(Notify::new()),
        terminal: Default::default(),
    };
    let long = "\0🦀\u{0001}\\\"".repeat(40_000);
    text(&events, false, &long)?;
    tool(&events, false, &long, Some(&long), Some(&long), Some(&long))?;
    file(&events, &long, Some(&long))?;
    for event in events.spool.lock().unwrap().after(0) {
        assert!(serde_json::to_vec(&event.payload)?.len() <= 32_000);
        for value in event.payload.as_object().unwrap().values() {
            assert!(!value.as_str().unwrap().contains('\0'));
        }
    }
    Ok(())
}

impl Transcript {
    async fn send(&mut self, value: Value) -> Result<()> {
        self.peer.write_all(value.to_string().as_bytes()).await?;
        self.peer.write_all(b"\n").await?;
        Ok(())
    }
}

const APPROVAL_RUN: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";

async fn begin_permission_turn(
    approvals: &Approvals,
    cancel: &CancellationToken,
    events: Events,
) -> Result<(Transcript, tokio::task::JoinHandle<Result<String>>)> {
    let (client, mock) = duplex(4096);
    let (reader, writer) = split(client);
    let task = Task {
        cwd: PathBuf::from("/recorded/worktree"),
        prompt: "Test permission".into(),
        feedback: None,
        model: None,
        attachment_directory: None,
        profile: None,
        isolation_program: None,
        flow_mode: Default::default(),
        inputs: tokio::sync::mpsc::unbounded_channel().1,
    };
    let port = approvals.port(APPROVAL_RUN.into(), cancel.clone());
    let worker = tokio::spawn(Rpc::new(writer, reader).execute(task, events, port));
    let mut peer = Transcript {
        peer: BufReader::new(mock),
        frames: TURN.lines(),
    };
    assert_eq!(peer.read().await?["method"], "initialize");
    peer.replay().await?;
    assert_eq!(peer.read().await?["method"], "session/new");
    peer.replay().await?;
    assert_eq!(peer.read().await?["method"], "session/prompt");
    Ok((peer, worker))
}

fn sample_permission(id: &str, kind: &str, raw_input: Value) -> Value {
    json!({
        "jsonrpc":"2.0", "id": id, "method":"session/request_permission",
        "params": {
            "sessionId":"recorded-session",
            "toolCall":{"toolCallId":id, "kind": kind, "status":"pending", "title":"Friendly label", "rawInput":raw_input},
            "options":[
                {"optionId":"always", "name":"Always", "kind":"allow_always"},
                {"optionId":"opaque-once-id", "name":"Once", "kind":"allow_once"},
                {"optionId":"deny", "name":"Reject", "kind":"reject_once"},
            ],
        },
    })
}

fn approval_events(dir: &Path) -> Result<Events> {
    Ok(Events {
        spool: Arc::new(Mutex::new(Spool::open(dir.join("events.jsonl"))?)),
        ready: Arc::new(Notify::new()),
        terminal: Default::default(),
    })
}

fn cancelled_response(id: &str) -> Value {
    json!({"jsonrpc":"2.0", "id":id, "result":{"outcome":{"outcome":"cancelled"}}})
}

#[tokio::test]
async fn approval_wait_does_not_block_progress_or_another_tool_request() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(3), async {
        let dir = tempfile::tempdir()?;
        let approvals = Approvals::default();
        approvals.set_supported(true);
        let cancel = CancellationToken::new();
        let events = approval_events(dir.path())?;
        let (mut peer, worker) = begin_permission_turn(&approvals, &cancel, events.clone()).await?;
        peer.send(sample_permission("shell", "execute", json!({"command":"git status --short"}))).await?;
        approvals.ready.notified().await;
        let (shell_id, shell) = approvals.unsent(&mut HashSet::new()).pop().context("no shell approval")?;
        assert_eq!(serde_json::to_value(shell)?["target"], json!({"kind":"command", "value":"git status --short"}));
        assert!(uuid::Uuid::parse_str(&shell_id)?.get_version_num() == 7);

        peer.send(json!({"jsonrpc":"2.0", "method":"session/update", "params": {
            "sessionId":"recorded-session", "update":{"sessionUpdate":"agent_message_chunk", "content":{"type":"text", "text":"Still streaming"}}
        }})).await?;
        peer.send(sample_permission("network", "fetch", json!({"url":"https://Example.test:8443/service"}))).await?;
        approvals.ready.notified().await;
        let (network_id, network) = approvals.unsent(&mut HashSet::from([shell_id.clone()])).pop().context("no network approval")?;
        assert_eq!(serde_json::to_value(network)?["target"], json!({"kind":"domain", "value":"example.test"}));
        assert_eq!(events.spool.lock().unwrap().after(0)[0].payload["text"], "Still streaming");
        assert!(!approvals.decide("wrong-run", &shell_id, ApprovalDecision::Approve.into()));
        assert!(approvals.decide(APPROVAL_RUN, &network_id, ApprovalDecision::Reject.into()));
        assert_eq!(peer.read().await?, cancelled_response("network"));
        assert!(approvals.decide(APPROVAL_RUN, &shell_id, ApprovalDecision::Approve.into()));
        assert_eq!(peer.read().await?, json!({"jsonrpc":"2.0","id":"shell","result":{"outcome":{"outcome":"selected","optionId":"opaque-once-id"}}}));
        assert!(!approvals.decide(APPROVAL_RUN, &shell_id, ApprovalDecision::Approve.into()));
        peer.send(json!({"jsonrpc":"2.0", "id":2, "result":{"stopReason":"end_turn"}})).await?;
        assert_eq!(worker.await??, "Still streaming");
        Ok::<_, anyhow::Error>(())
    }).await?
}

#[tokio::test]
async fn unsupported_malformed_and_cancelled_permissions_fail_closed() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(3), async {
        let dir = tempfile::tempdir()?;
        let approvals = Approvals::default();
        let cancel = CancellationToken::new();
        let (mut peer, worker) =
            begin_permission_turn(&approvals, &cancel, approval_events(dir.path())?).await?;
        let valid = || sample_permission("request", "execute", json!({"command":"git status"}));
        peer.send(valid()).await?;
        assert_eq!(peer.read().await?, cancelled_response("request"));
        approvals.set_supported(true);

        let mut wrong_session = valid();
        wrong_session["params"]["sessionId"] = json!("unrelated");
        let mut always_only = valid();
        always_only["params"]["options"]
            .as_array_mut()
            .unwrap()
            .remove(1);
        let mut duplicate_option_id = valid();
        duplicate_option_id["params"]["options"][0]["optionId"] = json!("opaque-once-id");
        let mut already_completed = valid();
        already_completed["params"]["toolCall"]["status"] = json!("completed");
        for invalid in [
            wrong_session,
            always_only,
            duplicate_option_id,
            already_completed,
            sample_permission("request", "other", json!({"command":"git status"})),
            sample_permission("request", "execute", json!({"command":["git", "status"]})),
            sample_permission("request", "execute", json!({"command":"git\0 status"})),
            sample_permission(
                "request",
                "execute",
                json!({"command":"git status", "additionalPermissions":{"network":true}}),
            ),
            sample_permission("request", "fetch", json!({"url":"file:///tmp"})),
        ] {
            peer.send(invalid).await?;
            assert_eq!(peer.read().await?, cancelled_response("request"));
            assert!(approvals.unsent(&mut HashSet::new()).is_empty());
        }
        peer.send(valid()).await?;
        approvals.ready.notified().await;
        let (id, _) = approvals
            .unsent(&mut HashSet::new())
            .pop()
            .context("no outstanding request")?;
        cancel.cancel();
        assert!(!approvals.decide(APPROVAL_RUN, &id, ApprovalDecision::Approve.into()));
        assert_eq!(peer.read().await?, cancelled_response("request"));
        assert!(worker.await?.unwrap_err().to_string().contains("cancelled"));
        assert!(approvals.unsent(&mut HashSet::new()).is_empty());
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn denies_permission_with_note_then_sends_note_in_next_turn_of_same_session() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(3), async {
        let directory = tempfile::tempdir()?;
        let approvals = Approvals::default();
        approvals.set_supported(true);
        approvals.set_interactive(true);
        let cancel = CancellationToken::new();
        let events = approval_events(directory.path())?;
        let (mut peer, worker) = begin_permission_turn(&approvals, &cancel, events).await?;
        let patch = "--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-old\n+new\n";
        peer.send(sample_permission("edit", "edit", json!({"patch":patch})))
            .await?;
        approvals.ready.notified().await;
        let (id, request) = approvals
            .unsent(&mut HashSet::new())
            .pop()
            .context("missing approval")?;
        let request = serde_json::to_value(request)?;
        assert_eq!(request["patch_preview"], patch);
        assert_eq!(request["patch_truncated"], false);
        assert_eq!(request["context"]["lastUserPrompt"], "Test permission");
        let note = "Only update the example.";
        assert!(approvals.decide(
            APPROVAL_RUN,
            &id,
            crate::wire::ApprovalReply {
                decision: ApprovalDecision::Reject,
                note: Some(note.into()),
                answers: None,
            }
        ));
        assert_eq!(
            peer.read().await?,
            json!({"jsonrpc":"2.0","id":"edit","result":{
                "outcome":{"outcome":"selected","optionId":"deny"}
            }})
        );
        peer.send(json!({"jsonrpc":"2.0", "id":2, "result":{"stopReason":"end_turn"}}))
            .await?;
        let next = peer.read().await?;
        assert_eq!(next["method"], "session/prompt");
        assert_eq!(next["params"]["sessionId"], "recorded-session");
        assert!(
            next["params"]["prompt"][0]["text"]
                .as_str()
                .unwrap()
                .contains(note)
        );
        peer.send(json!({"jsonrpc":"2.0", "id":3, "result":{"stopReason":"end_turn"}}))
            .await?;
        worker.await??;
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn elicitation_returns_multi_select_values_to_the_waiting_acp_request() -> Result<()> {
    tokio::time::timeout(Duration::from_secs(3), async {
        let directory = tempfile::tempdir()?;
        let approvals = Approvals::default();
        approvals.set_supported(true);
        approvals.set_interactive(true);
        let (mut peer, worker) = begin_permission_turn(&approvals, &CancellationToken::new(), approval_events(directory.path())?).await?;
        peer.send(json!({"jsonrpc":"2.0","id":"ask","method":"elicitation/create","params":{
            "sessionId":"recorded-session","mode":"form","message":"Pick scope","requestedSchema":{
                "type":"object","properties":{"scope":{"type":"array","items":{"type":"string","enum":["docs","tests"]}}}
            }
        }})).await?;
        approvals.ready.notified().await;
        let (id, request) = approvals.unsent(&mut HashSet::new()).pop().context("no question")?;
        assert_eq!(serde_json::to_value(request)?["questions"][0]["multiSelect"], true);
        let answers = serde_json::from_value(json!({"scope":["choice_0","choice_1"]}))?;
        assert!(approvals.decide(APPROVAL_RUN, &id, crate::wire::ApprovalReply {
            decision: ApprovalDecision::Approve, note: None, answers: Some(answers),
        }));
        assert_eq!(peer.read().await?, json!({"jsonrpc":"2.0","id":"ask","result":{
            "action":"accept","content":{"scope":["docs","tests"]}
        }}));
        peer.send(json!({"jsonrpc":"2.0", "id":2, "result":{"stopReason":"end_turn"}})).await?;
        worker.await??;
        Ok::<_, anyhow::Error>(())
    }).await?
}

#[tokio::test(start_paused = true)]
async fn retries_a_structured_usage_limit_once_and_cancels_a_pending_reset() -> Result<()> {
    for cancel_during_reset in [false, true] {
        let directory = tempfile::tempdir()?;
        let events = approval_events(directory.path())?;
        let cancellation = CancellationToken::new();
        let approvals = Approvals::default();
        let (mut peer, worker) =
            begin_permission_turn(&approvals, &cancellation, events.clone()).await?;
        let reset_at = (SystemTime::now() + Duration::from_millis(50))
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis();
        peer.send(
            json!({"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"limit",
              "data":{"kind":"usage_limit","reset_at":reset_at}
            }}),
        )
        .await?;
        events.ready.notified().await;
        let entries = events.spool.lock().unwrap().after(0);
        assert_eq!(entries[0].kind, "agent.status");
        assert_eq!(entries[0].payload["status"], "waiting_for_usage_reset");
        if cancel_during_reset {
            cancellation.cancel();
            assert!(worker.await?.unwrap_err().to_string().contains("cancelled"));
        } else {
            tokio::time::advance(Duration::from_millis(100)).await;
            let retry = peer.read().await?;
            assert_eq!(retry["params"]["sessionId"], "recorded-session");
            assert_eq!(retry["params"]["prompt"][0]["text"], "Test permission");
            peer.send(json!({"jsonrpc":"2.0", "id":3, "result":{"stopReason":"end_turn"}}))
                .await?;
            worker.await??;
        }
    }
    Ok(())
}
