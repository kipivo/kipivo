//! One socket owns its runs, reverse calls and bounded output queue.
//! Dropping the reader or writer cancels every unfinished turn on that socket.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use kipivo_agent::loop_runner::SteerQueue;
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use super::{ServerState, rpc};

const OUTBOUND_CAPACITY: usize = 32;
const MAX_ACTIVE_RUNS: usize = 32;
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const BROKER_TIMEOUT: Duration = Duration::from_secs(30);

type Reply = Result<String, String>;

struct RunEntry {
    cancel: CancellationToken,
    steer: SteerQueue,
}

pub(super) struct Connection {
    outbound: mpsc::Sender<Message>,
    closed: CancellationToken,
    runs: Mutex<HashMap<String, RunEntry>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
    next_call: AtomicU64,
    desktop_owner: Mutex<Option<String>>,
}

pub(super) struct ActiveRun {
    connection: Arc<Connection>,
    id: String,
    pub cancel: CancellationToken,
    pub steer: SteerQueue,
}

impl Drop for ActiveRun {
    fn drop(&mut self) {
        if let Ok(mut runs) = self.connection.runs.lock() {
            runs.remove(&self.id);
        }
    }
}

// A cancelled future never reaches the code after its await. Retire its slot
// even on timeout, disconnection or cancellation before the broker replies.
struct PendingCall<'a> {
    connection: &'a Connection,
    id: String,
}

impl Drop for PendingCall<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.connection.pending.lock() {
            pending.remove(&self.id);
        }
    }
}

impl Connection {
    fn new(parent: &CancellationToken) -> (Arc<Self>, mpsc::Receiver<Message>) {
        let (outbound, rx) = mpsc::channel(OUTBOUND_CAPACITY);
        let conn = Self {
            outbound,
            closed: parent.child_token(),
            runs: Mutex::default(),
            pending: Mutex::default(),
            next_call: AtomicU64::new(1),
            desktop_owner: Mutex::new(None),
        };
        (Arc::new(conn), rx)
    }

    pub fn register(self: &Arc<Self>, id: &str) -> Result<ActiveRun, &'static str> {
        let mut runs = self.runs.lock().map_err(|_| "run registry unavailable")?;
        if runs.contains_key(id) {
            return Err("run_id already active");
        }
        if runs.len() >= MAX_ACTIVE_RUNS {
            return Err("too many active runs");
        }
        let cancel = self.closed.child_token();
        let steer = SteerQueue::default();
        runs.insert(
            id.to_owned(),
            RunEntry {
                cancel: cancel.clone(),
                steer: steer.clone(),
            },
        );
        Ok(ActiveRun {
            connection: self.clone(),
            id: id.to_owned(),
            cancel,
            steer,
        })
    }

    pub fn stop(&self, id: &str) -> bool {
        if let Ok(runs) = self.runs.lock()
            && let Some(entry) = runs.get(id)
        {
            entry.cancel.cancel();
            return true;
        }
        false
    }

    pub fn steer(&self, id: &str, text: String) -> Result<bool, &'static str> {
        let queue = {
            let runs = self.runs.lock().map_err(|_| "run registry unavailable")?;
            runs.get(id).map(|entry| entry.steer.clone())
        };
        let Some(queue) = queue else {
            return Ok(false);
        };
        queue.push(text)?;
        Ok(true)
    }

    pub async fn send(&self, value: impl Serialize) -> Result<(), String> {
        let encoded = serde_json::to_string(&value).map_err(|_| "cannot encode core message")?;
        self.outbound
            .send(Message::Text(encoded.into()))
            .await
            .map_err(|_| "core connection closed".into())
    }

    pub async fn broker_call(&self, run_id: &str, tool: &str, arguments: &Value) -> Reply {
        let id = format!("bc-{}", self.next_call.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .map_err(|_| "broker registry unavailable")?
            .insert(id.clone(), tx);
        let call = PendingCall {
            connection: self,
            id,
        };
        let request = async {
            self.send(json!({ "broker_call": {
                "run_id": run_id, "call_id": call.id, "tool": tool, "arguments": arguments,
            }}))
            .await?;
            rx.await.map_err(|_| "desktop broker cancelled call")?
        };
        tokio::time::timeout(BROKER_TIMEOUT, request)
            .await
            .map_err(|_| "desktop broker call timed out")?
    }

    fn deliver(&self, id: &str, result: Reply) {
        if let Ok(mut pending) = self.pending.lock()
            && let Some(tx) = pending.remove(id)
        {
            let _ = tx.send(result);
        }
    }
}

// Preserve command order within a socket. Provider probes have their own queue
// so waiting on an HTTP endpoint cannot hold up local reads or a broker reply.
async fn process_requests(
    state: &ServerState,
    conn: &Arc<Connection>,
    mut requests: mpsc::Receiver<rpc::RpcRequest>,
) {
    while let Some(req) = requests.recv().await {
        let response = rpc::dispatch(state, req, conn).await;
        if conn.send(response).await.is_err() {
            return;
        }
    }
}

impl Connection {
    pub(super) fn set_desktop_owner(&self, state: &ServerState, owner: String) {
        let prev = if let Ok(mut guard) = self.desktop_owner.lock() {
            if guard.as_deref() == Some(owner.as_str()) {
                return;
            }
            guard.replace(owner.clone())
        } else {
            return;
        };
        if let Some(old) = prev {
            state.unregister_desktop_owner(&old);
        }
        state.register_desktop_owner(&owner);
    }

    pub(super) fn clear_desktop_owner(&self, state: &ServerState) {
        let prev = self
            .desktop_owner
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        if let Some(old) = prev {
            state.unregister_desktop_owner(&old);
        }
    }
}

struct DesktopPresenceGuard {
    state: ServerState,
    conn: Arc<Connection>,
}

impl Drop for DesktopPresenceGuard {
    fn drop(&mut self) {
        self.conn.clear_desktop_owner(&self.state);
    }
}

pub(super) async fn handle_socket(socket: WebSocket, state: ServerState) {
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (conn, mut rx) = Connection::new(&state.shutdown);
    let _presence = DesktopPresenceGuard {
        state: state.clone(),
        conn: conn.clone(),
    };
    let _close = conn.closed.clone().drop_guard();
    let mut changes = state.events_tx.subscribe();

    let writer = async {
        loop {
            let msg = tokio::select! {
                msg = rx.recv() => match msg {
                    Some(msg) => msg,
                    None => break,
                },
                change = changes.recv() => match change {
                    Ok(frame) => Message::Text(frame.into()),
                    // Broadcasts are refresh hints. Continue receiving after a lag spike.
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            };
            if !matches!(
                tokio::time::timeout(WRITE_TIMEOUT, ws_tx.send(msg)).await,
                Ok(Ok(()))
            ) {
                break;
            }
        }
    };
    let (commands, command_rx) = mpsc::channel(8);
    let (probes, probe_rx) = mpsc::channel(2);
    let reader = async {
        while let Some(Ok(msg)) = ws_rx.next().await {
            match msg {
                Message::Text(text) => {
                    if let Ok(frame) = serde_json::from_str::<rpc::BrokerReplyFrame>(&text) {
                        let reply = frame.broker_reply;
                        let result = match reply.error {
                            Some(err) if !err.is_empty() => Err(err),
                            _ => Ok(reply.result.unwrap_or_default()),
                        };
                        conn.deliver(&reply.call_id, result);
                        continue;
                    }
                    // Read control messages independently of slow RPCs. Register turns
                    // inline so an immediate stop always sees the new run.
                    let response = match serde_json::from_str::<rpc::RpcRequest>(&text) {
                        Err(_) => rpc::RpcResponse::invalid(),
                        Ok(req)
                            if matches!(
                                req.method.as_str(),
                                "hello" | "turn.start" | "turn.stop"
                            ) =>
                        {
                            rpc::dispatch(&state, req, &conn).await
                        }
                        Ok(req) => {
                            let queue = if req.method == "provider.probe" {
                                &probes
                            } else {
                                &commands
                            };
                            match queue.try_send(req) {
                                Ok(()) => continue,
                                Err(err) => rpc::RpcResponse::busy(err.into_inner()),
                            }
                        }
                    };
                    if conn.send(response).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                Message::Ping(payload) => {
                    if conn.outbound.send(Message::Pong(payload)).await.is_err() {
                        break;
                    }
                }
                Message::Pong(_) | Message::Binary(_) => {}
            }
        }
    };
    tokio::select! {
        _ = conn.closed.cancelled() => {}
        _ = process_requests(&state, &conn, command_rx) => {}
        _ = process_requests(&state, &conn, probe_rx) => {}
        _ = writer => {}
        _ = reader => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_ids_are_unique_only_within_their_socket() {
        let shutdown = CancellationToken::new();
        let (a, _rx) = Connection::new(&shutdown);
        let (b, _other_rx) = Connection::new(&shutdown);
        let first = a.register("same").unwrap();
        let other = b.register("same").unwrap();
        assert!(a.register("same").is_err());
        assert!(a.stop("same"));
        assert!(first.cancel.is_cancelled());
        assert!(!other.cancel.is_cancelled());
        drop(first);
        assert!(!a.stop("same"));
        let second = a.register("same").unwrap();
        a.closed.cancel();
        assert!(second.cancel.is_cancelled());
        assert!(!other.cancel.is_cancelled());
        shutdown.cancel();
        assert!(other.cancel.is_cancelled());
    }

    async fn next_call(rx: &mut mpsc::Receiver<Message>) -> (String, String) {
        let Message::Text(raw) = rx.recv().await.unwrap() else {
            panic!("missing broker request")
        };
        let value: Value = serde_json::from_str(&raw).unwrap();
        let call = &value["broker_call"];
        (
            call["run_id"].as_str().unwrap().into(),
            call["call_id"].as_str().unwrap().into(),
        )
    }

    #[tokio::test]
    async fn concurrent_broker_responses_are_correlated_and_cancel_drops_the_slot() {
        let (conn, mut rx) = Connection::new(&CancellationToken::new());
        let start = |name: &'static str| {
            let conn = conn.clone();
            tokio::spawn(async move { conn.broker_call(name, "web_search", &Value::Null).await })
        };
        let first = start("a");
        let (run_a, a) = next_call(&mut rx).await;
        let second = start("b");
        let (run_b, b) = next_call(&mut rx).await;
        assert_ne!(a, b);
        conn.deliver(&b, Ok(run_b));
        conn.deliver(&a, Ok(run_a));
        assert_eq!(first.await.unwrap().unwrap(), "a");
        assert_eq!(second.await.unwrap().unwrap(), "b");
        let third = start("a");
        let (_, c) = next_call(&mut rx).await;
        third.abort();
        assert!(third.await.unwrap_err().is_cancelled());
        assert!(conn.pending.lock().unwrap().is_empty());
        conn.deliver(&c, Ok("late".into()));
    }

    #[tokio::test]
    async fn a_full_queue_applies_backpressure_and_releases_on_disconnect() {
        let (conn, rx) = Connection::new(&CancellationToken::new());
        for _ in 0..OUTBOUND_CAPACITY {
            conn.send("frame").await.unwrap();
        }
        let mut next = std::pin::pin!(conn.send("extra"));
        assert!(futures_util::poll!(&mut next).is_pending());
        drop(rx);
        assert!(next.await.is_err());
    }
}
