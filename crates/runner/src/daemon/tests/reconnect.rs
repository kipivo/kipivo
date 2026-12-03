use super::*;
use crate::spool::{BATCH_SIZE, Spool};
use tokio::io::{DuplexStream, duplex};
use tokio_tungstenite::tungstenite::protocol::Role;

type TestSocket = WebSocketStream<DuplexStream>;

async fn receive(socket: &mut TestSocket) -> Result<Value> {
    let frame = tokio::time::timeout(Duration::from_secs(3), socket.next())
        .await?
        .context("fixture socket closed")??;
    Ok(serde_json::from_str(frame.to_text()?)?)
}

async fn send(socket: &mut TestSocket, message: Value) -> Result<()> {
    socket.send(Message::text(message.to_string())).await?;
    Ok(())
}

async fn connect(
    mut daemon: Daemon,
    local_cursor: u32,
    server_cursor: u32,
) -> Result<(TestSocket, JoinHandle<(Daemon, Result<()>)>)> {
    let (client, server) = duplex(64 * 1024);
    let mut client = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
    let mut server = WebSocketStream::from_raw_socket(server, Role::Server, None).await;
    let session = tokio::spawn(async move {
        let result = daemon.session(&mut client, &CancellationToken::new()).await;
        (daemon, result)
    });
    let hello = receive(&mut server).await?;
    assert_eq!(
        hello["active_runs"],
        json!([{"run_id":REVIEWED, "last_acked_seq":local_cursor}])
    );
    send(
        &mut server,
        json!({"type":"welcome", "ok":true, "protocol_version":1,
            "resume":[{"run_id":REVIEWED, "last_acked_seq":server_cursor}], "cleanup_run_ids":[]}),
    )
    .await?;
    assert_eq!(receive(&mut server).await?["type"], "run.accepted");
    Ok((server, session))
}

fn payload(seq: u32) -> Value {
    json!({"text": format!("fixture event {seq}")})
}

fn emit(events: &Events, last: &mut u32, count: u32) -> Result<()> {
    for _ in 0..count {
        *last += 1;
        events.emit("agent.message", payload(*last))?;
    }
    Ok(())
}

fn check_batch(frame: &Value, received: &mut u32, emitted: u32) {
    assert_eq!(frame["type"], "events");
    assert_eq!(frame["run_id"], REVIEWED);
    let events = frame["events"].as_array().unwrap();
    assert!(!events.is_empty() && events.len() <= BATCH_SIZE);
    for event in events {
        *received += 1;
        assert!(*received <= emitted);
        assert_eq!(
            *event,
            json!({"seq":*received, "kind":"agent.message", "payload": payload(*received)})
        );
    }
}

async fn ack(socket: &mut TestSocket, seq: u32, received: &mut u32, emitted: u32) -> Result<()> {
    send(socket, json!({"type":"ack", "run_id":REVIEWED, "seq":seq})).await?;
    send(socket, json!({"type":"ping"})).await?;
    loop {
        let frame = receive(socket).await?;
        if frame["type"] == "pong" {
            return Ok(());
        }
        check_batch(&frame, received, emitted);
    }
}

#[tokio::test]
async fn repeated_websocket_drops_replay_a_persisted_high_volume_stream_in_order() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = Home::new(temp.path().join("home"))?;
    let mut daemon = Daemon::load(home.clone(), vec![], Arc::new(Logger::new(&home)))?;
    let directory = home.0.join("runs").join(REVIEWED);
    fs::create_dir(&directory)?;
    let run = Run::open(
        directory.clone(),
        Record {
            project: Some(PROJECT.into()),
            project_kind: crate::state::ProjectKind::Git,
            base_sha: Some("a".repeat(40)),
            subject: "Fixture output".into(),
            outcome: None,
            cleanup: false,
        },
        daemon.ready.clone(),
    )?;
    run.save()?;
    let events = run.events.clone();
    daemon.runs.insert(REVIEWED.into(), run);

    let mut last = 0;
    let spool_path = directory.join("events.jsonl");
    let mut local_cursor = 0;
    let mut server_cursor = 0;
    for _ in 0..5 {
        emit(&events, &mut last, 100)?;
        let (mut socket, session) = connect(daemon, local_cursor, server_cursor).await?;
        emit(&events, &mut last, 100)?;
        let mut received = server_cursor;
        while received < server_cursor + 140 {
            check_batch(&receive(&mut socket).await?, &mut received, last);
        }
        local_cursor = server_cursor + 100;
        server_cursor += 120;
        ack(&mut socket, local_cursor, &mut received, last).await?;
        emit(&events, &mut last, 40)?;
        // Drop without reading the new batches. The server committed more than it acknowledged.
        drop(socket);
        let (reconnected, outcome) = tokio::time::timeout(IO_TIMEOUT, session).await??;
        assert!(outcome.is_err());
        daemon = reconnected;
        let spool = Spool::open(spool_path.clone())?;
        assert_eq!(spool.acked(), local_cursor);
        assert_eq!(spool.last_seq(), last);
        assert_eq!(spool.after(local_cursor)[0].seq, local_cursor + 1);
    }

    assert_eq!(last, 1_200);
    let (mut socket, session) = connect(daemon, local_cursor, server_cursor).await?;
    let mut received = server_cursor;
    while received < last {
        check_batch(&receive(&mut socket).await?, &mut received, last);
    }
    ack(&mut socket, last, &mut received, last).await?;
    drop(socket);
    let (_, outcome) = tokio::time::timeout(IO_TIMEOUT, session).await??;
    assert!(outcome.is_err());
    let mut spool = Spool::open(spool_path)?;
    assert_eq!(spool.acked(), last);
    assert!(spool.after(0).is_empty());
    spool.emit("agent.message", payload(last + 1))?;
    assert_eq!(spool.after(last)[0].seq, last + 1);
    Ok(())
}
