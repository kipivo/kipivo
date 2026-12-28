//! The CLI drives identical typed events locally and through an authenticated
//! WebSocket. A failed turn drops its connection and is never submitted twice.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::header;
use futures_util::{SinkExt, StreamExt};
use kipivo_agent::loop_runner::{TurnRequest, run_turn};
use kipivo_agent::types::ProviderConfig;
use serde::Serialize;
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::{Message as WsMessage, client::IntoClientRequest};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use tokio_util::sync::CancellationToken;

use super::rpc::TurnStartParams;
use super::turn::{ProjectCache, TurnTools};
use super::{MAX_WS_MESSAGE_BYTES, Message, TurnEvent, read_token};
use crate::db::CoreDb;
use crate::storage::UserSettings;

type WsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;
const IO_TIMEOUT: Duration = Duration::from_secs(10);
const RPC_TIMEOUT: Duration = Duration::from_secs(30);
const TURN_TIMEOUT: Duration = Duration::from_secs(600);

fn runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("failed to initialize runtime: {e}"))
}

async fn connect_ws(port: u16, data_dir: &Path) -> Result<WsStream, String> {
    let token = read_token(data_dir)?.ok_or("missing serve-token")?;
    let mut req = format!("ws://127.0.0.1:{port}/ws")
        .into_client_request()
        .map_err(|_| "invalid ws request")?;
    let auth = format!("Bearer {token}")
        .parse()
        .map_err(|_| "invalid serve-token")?;
    req.headers_mut().insert(header::AUTHORIZATION, auth);
    let (ws, _) = timeout(IO_TIMEOUT, tokio_tungstenite::connect_async(req))
        .await
        .map_err(|_| "connection to kipivo serve timed out")?
        .map_err(|e| format!("cannot connect to kipivo serve: {e}"))?;
    Ok(ws)
}

#[derive(Serialize)]
struct Request<'a, T> {
    id: u64,
    method: &'a str,
    params: T,
}

fn encode(id: u64, method: &str, params: impl Serialize) -> Result<WsMessage, String> {
    let raw = serde_json::to_string(&Request { id, method, params })
        .map_err(|_| "cannot encode core request")?;
    if raw.len() > MAX_WS_MESSAGE_BYTES {
        return Err("encoded core request exceeds 4 MiB limit".into());
    }
    Ok(WsMessage::Text(raw.into()))
}

async fn send(ws: &mut WsStream, request: WsMessage) -> Result<(), String> {
    timeout(IO_TIMEOUT, ws.send(request))
        .await
        .map_err(|_| "core write timed out")?
        .map_err(|_| "core disconnected during send, request outcome unknown".into())
}

async fn next_frame(ws: &mut WsStream) -> Result<Value, String> {
    while let Some(frame) = ws.next().await {
        match frame.map_err(|_| "core websocket disconnected")? {
            WsMessage::Text(text) => {
                return serde_json::from_str(&text).map_err(|_| "invalid core reply".into());
            }
            WsMessage::Close(_) => break,
            _ => continue,
        }
    }
    Err("connection closed before reply".into())
}

fn check_reply(frame: &Value) -> Result<(), String> {
    if let Some(error) = frame.get("error") {
        return Err(error["message"]
            .as_str()
            .unwrap_or("core request failed")
            .into());
    }
    Ok(())
}

pub fn check_health(port: u16) -> Result<(), String> {
    runtime()?.block_on(async {
        let response = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{port}/health"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .map_err(|_| "health check failed")?;
        if !response.status().is_success()
            || response
                .text()
                .await
                .map_err(|_| "cannot read health body")?
                != "kipivo"
        {
            return Err("unexpected health response".to_owned());
        }
        println!("ok 127.0.0.1:{port}");
        Ok(())
    })
}

pub fn call_ws(port: u16, data_dir: &Path, method: &str, params: Value) -> Result<Value, String> {
    let request = encode(1, method, params)?;
    runtime()?.block_on(async {
        timeout(RPC_TIMEOUT, async {
            let mut ws = connect_ws(port, data_dir).await?;
            send(&mut ws, request).await?;
            loop {
                let mut frame = next_frame(&mut ws).await?;
                if frame["id"] == 1 {
                    check_reply(&frame)?;
                    return Ok(frame["result"].take());
                }
            }
        })
        .await
        .map_err(|_| "core RPC timed out")?
    })
}

enum Backend {
    Local {
        http: reqwest::Client,
        projects: Arc<Mutex<ProjectCache>>,
        db: Arc<Mutex<CoreDb>>,
    },
    Remote {
        port: u16,
        data_dir: PathBuf,
        socket: Option<Box<WsStream>>,
    },
}

/// A session has one active turn at a time. Keep either local execution state
/// or a socket warm across turns, without opening a second database in remote mode.
pub struct CliSession {
    rt: tokio::runtime::Runtime,
    backend: Backend,
    seq: u64,
}

impl CliSession {
    pub fn new(port: Option<u16>, data_dir: &Path) -> Result<Self, String> {
        let backend = match port {
            Some(port) => Backend::Remote {
                port,
                data_dir: data_dir.to_owned(),
                socket: None,
            },
            None => Backend::Local {
                http: kipivo_agent::provider::http_client()?,
                projects: Arc::default(),
                db: Arc::new(Mutex::new(CoreDb::open(data_dir)?)),
            },
        };
        Ok(Self {
            rt: runtime()?,
            backend,
            seq: 0,
        })
    }

    pub fn settings(&self) -> Result<UserSettings, String> {
        match &self.backend {
            Backend::Local { db, .. } => db.lock().map_err(|_| "db poisoned")?.load_settings(),
            Backend::Remote { port, data_dir, .. } => {
                let value = call_ws(*port, data_dir, "settings.get", Value::Null)?;
                serde_json::from_value(value).map_err(|_| "invalid settings response".into())
            }
        }
    }

    pub fn ask(
        &mut self,
        root: Option<&Path>,
        allow_write: bool,
        providers: Vec<ProviderConfig>,
        messages: Vec<Message>,
        mut on_event: impl FnMut(&TurnEvent) -> Result<(), String>,
    ) -> Result<String, String> {
        self.seq += 1;
        let seq = self.seq;
        let run_id = format!("cli-{seq}");
        let turn = async {
            match &mut self.backend {
                Backend::Remote {
                    port,
                    data_dir,
                    socket,
                } => {
                    let params = TurnStartParams {
                        run_id: run_id.clone(),
                        root: root.map(|p| p.to_string_lossy().into_owned()),
                        allow_write,
                        broker_tools: Vec::new(),
                        providers,
                        messages,
                    };
                    // Reject over-budget input before touching the cached connection.
                    let request = encode(seq, "turn.start", params)?;
                    let mut ws = match socket.take() {
                        Some(ws) => ws,
                        None => Box::new(connect_ws(*port, data_dir).await?),
                    };
                    send(&mut ws, request).await?;
                    let reply = receive_turn(&mut ws, seq, &run_id, on_event).await?;
                    *socket = Some(ws);
                    Ok(reply)
                }
                Backend::Local { http, projects, db } => {
                    let executor = TurnTools {
                        run_id: run_id.clone(),
                        root: root.map(Path::to_path_buf),
                        allow_write,
                        broker_tools: Vec::new(),
                        projects: projects.clone(),
                        db: db.clone(),
                        broker: None,
                    };
                    let request = TurnRequest {
                        run_id,
                        providers,
                        messages,
                        tools: executor.specs(),
                    };
                    run_turn(
                        http,
                        request,
                        &executor,
                        |event| std::future::ready(on_event(&event)),
                        CancellationToken::new(),
                    )
                    .await
                }
            }
        };
        self.rt.block_on(async {
            timeout(TURN_TIMEOUT, turn)
                .await
                .map_err(|_| "turn timed out")?
        })
    }
}

async fn receive_turn(
    ws: &mut WsStream,
    seq: u64,
    run_id: &str,
    mut on_event: impl FnMut(&TurnEvent) -> Result<(), String>,
) -> Result<String, String> {
    loop {
        let mut frame = next_frame(ws).await?;
        if frame["id"] == seq {
            check_reply(&frame)?;
            if frame["result"]["started"] != true || frame["result"]["run_id"] != run_id {
                return Err("invalid turn acknowledgement".into());
            }
        }
        if frame["event"] != "turn.event" || frame["data"]["run_id"] != run_id {
            continue;
        }
        let event: TurnEvent =
            serde_json::from_value(frame["data"].take()).map_err(|_| "invalid turn event")?;
        on_event(&event)?;
        match event {
            TurnEvent::Done { text, .. } => return Ok(text),
            TurnEvent::Error { message, .. } => return Err(message),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_oversized_encoded_requests_before_connecting() {
        let text = "\n".repeat(MAX_WS_MESSAGE_BYTES / 2);
        assert!(encode(1, "turn.start", text).is_err());
        assert!(encode(1, "hello", Value::Null).is_ok());
    }

    #[test]
    fn remote_clients_do_not_create_a_profile_or_token() {
        let dir = tempfile::tempdir().unwrap();
        let session = CliSession::new(Some(1), dir.path()).unwrap();
        assert!(session.settings().is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
