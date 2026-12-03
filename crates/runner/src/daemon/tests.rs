use super::*;
use crate::{Binding, process};
use crate::{git::Checkout, wire::valid_id};
use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use tokio::net::TcpListener;
use tokio::net::TcpStream;
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};

mod reconnect;

const PROJECT: &str = "018f47ca-d1b0-7ec0-81a2-222222222222";
const REVIEWED: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";
const OFFLINE: &str = "018f47ca-d1b0-7ec0-81a2-333333333333";
const REMOTE: &str = "https://example.test/project.git";

async fn git(path: &Path, args: &[&str]) -> Result<String> {
    let mut command = process::command("git", path);
    command
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgSign=false",
        ])
        .args(args);
    let result = process::complete(
        process::run(command, None, 4096, IO_TIMEOUT, &CancellationToken::new()).await,
    )?;
    Ok(result.stdout.trim().into())
}

async fn server_message(socket: &mut WebSocketStream<TcpStream>, value: Value) -> Result<()> {
    socket.send(Message::Text(value.to_string().into())).await?;
    Ok(())
}

async fn runner_message(socket: &mut WebSocketStream<TcpStream>) -> Result<Value> {
    let message = tokio::time::timeout(Duration::from_secs(2), socket.next())
        .await?
        .context("runner reconnected prematurely")??;
    Ok(serde_json::from_str(message.to_text()?)?)
}

#[tokio::test]
async fn terminal_cleanup_removes_worktrees_and_idle_socket_stays_open() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().join("home"))?;
    let repo = temp.path().join("repo");
    fs::create_dir(&repo)?;
    git(&repo, &["init", "-b", "main"]).await?;
    git(&repo, &["config", "user.name", "Runner fixture"]).await?;
    git(&repo, &["config", "user.email", "runner@example.test"]).await?;
    git(&repo, &["remote", "add", "origin", REMOTE]).await?;
    git(&repo, &["commit", "--allow-empty", "-m", "Initial"]).await?;
    let base = git(&repo, &["rev-parse", "HEAD"]).await?;
    let binding = Binding {
        kind: crate::state::ProjectKind::Git,
        local_path: repo,
        repo_url: REMOTE.into(),
        default_branch: "main".into(),
    };
    home.bind(PROJECT.into(), binding.clone())?;
    let executors = executor::available(Some("mock".into())).await?;
    let mut daemon = Daemon::load(home.clone(), executors, Arc::new(Logger::new(&home)))?;
    let mut paths = Vec::new();
    for id in [REVIEWED, OFFLINE] {
        let checkout = Checkout::resolve(&home, &binding, PROJECT, id).await?;
        checkout.add(&base, None).await?;
        let directory = home.0.join("runs").join(id);
        fs::create_dir(&directory)?;
        let run = Run::open(
            directory.clone(),
            Record {
                project: Some(PROJECT.into()),
                project_kind: crate::state::ProjectKind::Git,
                base_sha: Some(base.clone()),
                subject: "Recorded change".into(),
                outcome: Some(Outcome::Ready {
                    head: Some(base.clone()),
                    checkpoint_sha: None,
                    summary: "done".into(),
                    diff: "".into(),
                    diff_truncated: false,
                    diff_file_id: None,
                    checks: "[]".into(),
                    preview_file_id: None,
                    evidence: Default::default(),
                }),
                cleanup: false,
            },
            daemon.ready.clone(),
        )?;
        run.save()?;
        let attachments = directory.join("attachments");
        fs::create_dir_all(&attachments)?;
        fs::write(attachments.join("fixture.txt"), "attachment")?;
        run.events.emit("agent.message", json!({"text":"done"}))?;
        paths.push((directory, checkout.worktree));
        daemon.runs.insert(id.into(), run);
    }
    let socket_listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = format!("ws://{}", socket_listener.local_addr()?);
    let (client, server) = tokio::try_join!(
        async {
            let (socket, _) = tokio_tungstenite::connect_async(endpoint).await?;
            Ok::<_, anyhow::Error>(socket)
        },
        async {
            let (tcp, _) = socket_listener.accept().await?;
            Ok::<_, anyhow::Error>(tokio_tungstenite::accept_async(tcp).await?)
        },
    )?;
    let mut client = client;
    let mut server = server;
    let stop = CancellationToken::new();
    let daemon_stop = stop.clone();
    let session = tokio::spawn(async move {
        daemon.session(&mut client, &daemon_stop).await?;
        Ok::<_, anyhow::Error>(daemon)
    });
    let hello = runner_message(&mut server).await?;
    assert_eq!(hello["capabilities"]["cleanup_push"], true);
    assert_eq!(hello["active_runs"].as_array().unwrap().len(), 2);
    server_message(&mut server, json!({"type":"welcome", "ok":true, "protocol_version":1, "resume":[], "cleanup_run_ids":[OFFLINE]})).await?;
    server_message(&mut server, json!({"type":"ping"})).await?;
    assert_eq!(runner_message(&mut server).await?, json!({"type":"pong"}));
    assert!(paths[0].0.exists() && paths[0].1.exists());
    assert!(!paths[1].0.exists() && !paths[1].1.exists());

    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(9)).await;
    tokio::time::resume();
    // Give the elapsed tick a chance to run before sending another frame.
    tokio::task::yield_now().await;
    server_message(&mut server, json!({"type":"ping"})).await?;
    assert_eq!(runner_message(&mut server).await?, json!({"type":"pong"}));

    for _ in 0..2 {
        server_message(
            &mut server,
            json!({"type":"run.cleanup", "run_id":REVIEWED}),
        )
        .await?;
    }
    server_message(&mut server, json!({"type":"ping"})).await?;
    assert_eq!(runner_message(&mut server).await?, json!({"type":"pong"}));
    assert!(!paths[0].0.exists() && !paths[0].1.exists());
    stop.cancel();
    assert!(session.await??.runs.is_empty());
    Ok(())
}

async fn approval_session(
    mut daemon: Daemon,
    enabled: bool,
) -> Result<(WebSocketStream<TcpStream>, JoinHandle<Daemon>)> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = format!("ws://{}", listener.local_addr()?);
    let (mut client, mut server) = tokio::try_join!(
        async {
            let (socket, _) = tokio_tungstenite::connect_async(endpoint).await?;
            Ok::<_, anyhow::Error>(socket)
        },
        async {
            let (tcp, _) = listener.accept().await?;
            Ok::<_, anyhow::Error>(tokio_tungstenite::accept_async(tcp).await?)
        },
    )?;
    let task = tokio::spawn(async move {
        let _ = daemon.session(&mut client, &CancellationToken::new()).await;
        daemon
    });
    let hello = runner_message(&mut server).await?;
    assert_eq!(hello["capabilities"]["approval_requests"], true);
    let mut welcome = json!({"type":"welcome", "ok":true, "protocol_version":1,
        "resume":[], "cleanup_run_ids":[]});
    if enabled {
        welcome["approval_requests"] = json!(true);
    }
    server_message(&mut server, welcome).await?;
    Ok((server, task))
}

#[tokio::test]
async fn approval_requests_replay_after_reconnect_and_reject_on_downgrade() -> Result<()> {
    use crate::{
        approvals::PermissionRequest,
        wire::{ApprovalDecision, ApprovalKind, ApprovalTarget, ApprovalTargetKind},
    };

    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().join("home"))?;
    let daemon = Daemon::load(home.clone(), vec![], Arc::new(Logger::new(&home)))?;
    let port = daemon
        .approvals
        .port(REVIEWED.into(), CancellationToken::new());
    let other_port = daemon
        .approvals
        .port(OFFLINE.into(), CancellationToken::new());
    let request = || PermissionRequest {
        kind: ApprovalKind::ShellCommand,
        target: ApprovalTarget {
            kind: ApprovalTargetKind::Command,
            value: "git status".into(),
        },
        description: None,
        details: Default::default(),
    };

    let (mut socket, session) = approval_session(daemon, true).await?;
    server_message(&mut socket, json!({"type":"ping"})).await?;
    assert_eq!(runner_message(&mut socket).await?, json!({"type":"pong"}));
    let request_port = port.clone();
    let first = tokio::spawn(async move { request_port.decide(request()).await });
    let initial = runner_message(&mut socket).await?;
    assert_eq!(initial["type"], "run.approval_request");
    let request_id = initial["request_id"]
        .as_str()
        .context("missing request ID")?;
    assert!(valid_id(request_id));
    let decision = |run: &str| {
        json!({"type":"run.approval_decision", "run_id":run,
        "request_id":request_id, "decision":"approve"})
    };
    server_message(&mut socket, decision(OFFLINE)).await?;
    server_message(&mut socket, json!({"type":"ping"})).await?;
    assert_eq!(runner_message(&mut socket).await?, json!({"type":"pong"}));
    let other = tokio::spawn(async move { other_port.decide(request()).await });
    let other_request = runner_message(&mut socket).await?;
    assert_eq!(other_request["run_id"], OFFLINE);
    server_message(
        &mut socket,
        json!({"type":"run.approval_decision", "run_id":OFFLINE,
        "request_id":other_request["request_id"], "decision":"reject"}),
    )
    .await?;
    assert_eq!(
        tokio::time::timeout(IO_TIMEOUT, other).await??.decision,
        ApprovalDecision::Reject
    );
    assert!(!first.is_finished());
    socket.close(None).await?;
    let daemon = session.await?;

    let (mut socket, session) = approval_session(daemon, true).await?;
    assert_eq!(runner_message(&mut socket).await?, initial);
    server_message(&mut socket, decision(REVIEWED)).await?;
    assert_eq!(
        tokio::time::timeout(IO_TIMEOUT, first).await??.decision,
        ApprovalDecision::Approve
    );
    server_message(&mut socket, decision(REVIEWED)).await?;

    let request_port = port.clone();
    let second = tokio::spawn(async move { request_port.decide(request()).await });
    let new_request = runner_message(&mut socket).await?;
    assert_eq!(new_request["type"], "run.approval_request");
    assert_ne!(new_request["request_id"], initial["request_id"]);
    socket.close(None).await?;
    let daemon = session.await?;

    let (mut socket, session) = approval_session(daemon, false).await?;
    assert_eq!(
        tokio::time::timeout(IO_TIMEOUT, second).await??.decision,
        ApprovalDecision::Reject
    );
    assert_eq!(
        port.decide(request()).await.decision,
        ApprovalDecision::Reject
    );
    server_message(&mut socket, json!({"type":"ping"})).await?;
    assert_eq!(runner_message(&mut socket).await?, json!({"type":"pong"}));
    socket.close(None).await?;
    let _ = session.await?;
    Ok(())
}

#[tokio::test]
async fn merge_receipts_replay_with_the_persisted_or_legacy_strategy() -> Result<()> {
    use crate::wire::{MergeError, MergeStrategy, RunnerMessage};

    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().join("home"))?;
    let head = "a".repeat(40);
    let merged = "b".repeat(40);
    for (id, strategy) in [(REVIEWED, Some("rebase")), (OFFLINE, None)] {
        let dir = home.0.join("runs").join(id);
        fs::create_dir_all(&dir)?;
        let mut outcome = json!({ "head": head, "sha": merged });
        if let Some(strategy) = strategy {
            outcome["strategy"] = json!(strategy);
        }
        fs::write(
            dir.join("run.json"),
            serde_json::to_vec(&json!({
                "project": null,
                "base_sha": null,
                "subject": "Delivery",
                "outcome": { "Merged": outcome },
                "cleanup": true
            }))?,
        )?;
    }

    let executors = executor::available(Some("mock".into())).await?;
    let mut daemon = Daemon::load(home.clone(), executors, Arc::new(Logger::new(&home)))?;
    for (id, strategy) in [
        (REVIEWED, MergeStrategy::Rebase),
        (OFFLINE, MergeStrategy::Squash),
    ] {
        let reply = daemon.merge(id, &head, strategy).await?;
        assert!(matches!(
            reply,
            RunnerMessage::Merged { run_id, merged_sha, .. } if run_id == id && merged_sha == merged
        ));
        assert!(matches!(
            daemon.merge(id, &head, MergeStrategy::Merge).await?,
            RunnerMessage::Conflict {
                error_code: MergeError::MergeConflict,
                ..
            }
        ));
    }
    Ok(())
}
