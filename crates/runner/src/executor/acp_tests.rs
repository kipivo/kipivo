use super::*;
use crate::spool::Spool;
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
        },
        events.clone(),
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
