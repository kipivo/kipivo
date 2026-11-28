use super::*;
use crate::{Binding, process};
use serde_json::{Value, json};
use std::path::Path;
use tokio::net::TcpListener;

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
        local_path: repo,
        repo_url: REMOTE.into(),
        default_branch: "main".into(),
    };
    home.bind(PROJECT.into(), binding.clone())?;
    let executors = executor::available(Some("mock".into())).await?;
    let mut daemon = Daemon::load(home.clone(), executors)?;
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
                base_sha: Some(base.clone()),
                subject: "Recorded change".into(),
                outcome: Some(Outcome::Ready {
                    head: base.clone(),
                    summary: "done".into(),
                    diff: "".into(),
                    diff_truncated: false,
                    checks: "[]".into(),
                }),
                cleanup: false,
            },
            daemon.ready.clone(),
        )?;
        run.save()?;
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
