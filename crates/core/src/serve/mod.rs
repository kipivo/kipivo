//! Authenticated localhost WebSocket server for the Rust core (ADR-0012).
//!
//! Security model:
//! - Binds strictly to 127.0.0.1.
//! - Rejects any request carrying an `Origin` header (403) so browser pages cannot connect.
//! - Verifies `Host` matches `127.0.0.1:<port>` or `localhost:<port>` (403) against DNS rebinding.
//! - Requires `Authorization: Bearer <serve-token>` verified in constant time (401) on `/ws`.

pub mod client;
mod connection;
mod instance;
mod rpc;
mod scheduler;
mod turn;

pub use client::{CliSession, call_ws, check_health};
pub use kipivo_agent::types::{Message, Role, TurnEvent};

use std::collections::{HashMap, HashSet};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::State;
use axum::extract::ws::WebSocketUpgrade;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::get;
use connection::handle_socket;
use serde_json::json;
use tokio::net::TcpListener;
use tokio::sync::{Notify, broadcast};
use tokio_util::sync::CancellationToken;

use crate::db::CoreDb;

pub(crate) const PROTOCOL_VERSION: u32 = 2;
pub(crate) const TOKEN_FILE: &str = "serve-token";
pub(crate) const MAX_READ_BYTES: usize = 2 * 1024 * 1024;
const MAX_WS_MESSAGE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug)]
pub struct ServeOptions {
    pub port: u16,
    pub data_dir: PathBuf,
    pub ready_stdout: bool,
    pub exit_on_stdin_eof: bool,
}

#[derive(Clone)]
pub(crate) struct ActiveTaskHandle {
    pub(crate) owner: String,
    pub(crate) routine_id: Option<String>,
    pub(crate) run_after_quit: bool,
    pub(crate) cancel: CancellationToken,
}

#[derive(Clone)]
pub(crate) struct ServerState {
    pub(crate) port: u16,
    pub(crate) data_dir: PathBuf,
    pub(crate) token: Arc<String>,
    pub(crate) projects: Arc<Mutex<turn::ProjectCache>>,
    pub(crate) db: Arc<Mutex<CoreDb>>,
    pub(crate) events_tx: broadcast::Sender<String>,
    pub(crate) http: reqwest::Client,
    pub(crate) scheduler_wake: Arc<Notify>,
    pub(crate) desktop_owners: Arc<Mutex<HashMap<String, usize>>>,
    pub(crate) active_foreground_turns: Arc<AtomicUsize>,
    pub(crate) active_tasks: Arc<Mutex<HashMap<String, ActiveTaskHandle>>>,
    shutdown: CancellationToken,
}

impl ServerState {
    pub(crate) fn register_desktop_owner(&self, owner: &str) {
        if let Ok(mut map) = self.desktop_owners.lock() {
            *map.entry(owner.to_string()).or_insert(0) += 1;
        }
        self.scheduler_wake.notify_one();
    }

    pub(crate) fn unregister_desktop_owner(&self, owner: &str) {
        let went_offline = if let Ok(mut map) = self.desktop_owners.lock() {
            if let Some(count) = map.get_mut(owner) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    map.remove(owner);
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };
        if went_offline && let Ok(tasks) = self.active_tasks.lock() {
            for handle in tasks.values() {
                if handle.owner == owner && !handle.run_after_quit {
                    handle.cancel.cancel();
                }
            }
        }
    }

    pub(crate) fn online_desktop_owners(&self) -> HashSet<String> {
        self.desktop_owners
            .lock()
            .map(|map| map.keys().cloned().collect())
            .unwrap_or_default()
    }

    pub(crate) fn cancel_active_task(&self, task_id: &str) -> bool {
        if let Ok(tasks) = self.active_tasks.lock()
            && let Some(handle) = tasks.get(task_id)
        {
            handle.cancel.cancel();
            return true;
        }
        false
    }

    pub(crate) fn cancel_active_routine_tasks(&self, routine_id: &str) -> usize {
        let mut count = 0;
        if let Ok(tasks) = self.active_tasks.lock() {
            for handle in tasks.values() {
                if handle.routine_id.as_deref() == Some(routine_id) {
                    handle.cancel.cancel();
                    count += 1;
                }
            }
        }
        count
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    run_with(parse_args(args)?)
}

/// Shared entry point for the typed CLI and the desktop helper's stdio launcher.
pub fn run_with(parsed: ServeOptions) -> Result<(), String> {
    let token = load_or_create_token(&parsed.data_dir)?;
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("failed to initialize runtime: {e}"))?;
    rt.block_on(serve_async(parsed, token))
}

fn parse_args(args: &[String]) -> Result<ServeOptions, String> {
    let mut port: u16 = 0;
    let mut data_dir: Option<PathBuf> = None;
    let mut ready_stdout = false;
    let mut exit_on_stdin_eof = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--port" => {
                let raw = args.get(i + 1).ok_or("missing value for --port")?;
                port = raw.parse::<u16>().map_err(|_| "invalid --port")?;
                i += 1;
            }
            "--data-dir" => {
                let raw = args.get(i + 1).ok_or("missing value for --data-dir")?;
                data_dir = Some(PathBuf::from(raw));
                i += 1;
            }
            "--ready-stdout" => ready_stdout = true,
            "--exit-on-stdin-eof" => exit_on_stdin_eof = true,
            other => return Err(format!("unknown serve option: {other}")),
        }
        i += 1;
    }
    let data_dir = data_dir.ok_or("missing --data-dir <dir>")?;
    Ok(ServeOptions {
        port,
        data_dir,
        ready_stdout,
        exit_on_stdin_eof,
    })
}

fn read_token(data_dir: &Path) -> Result<Option<String>, String> {
    let token_path = data_dir.join(TOKEN_FILE);
    if let Some(existing) = crate::storage::read_bounded(&token_path, 1024)? {
        let trimmed = existing.trim();
        if trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(Some(trimmed.to_string()));
        }
        return Err("invalid serve-token".into());
    }
    Ok(None)
}

fn load_or_create_token(data_dir: &Path) -> Result<String, String> {
    crate::storage::ensure_private_dir(data_dir)?;
    if let Some(existing) = read_token(data_dir)? {
        return Ok(existing);
    }
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| format!("cannot generate serve token: {e}"))?;
    let mut token = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut token, "{b:02x}");
    }
    if crate::storage::create_private(&data_dir.join(TOKEN_FILE), token.as_bytes())? {
        return Ok(token);
    }
    read_token(data_dir)?.ok_or_else(|| "serve-token unavailable".into())
}

async fn serve_async(args: ServeOptions, token: String) -> Result<(), String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, args.port));
    let listener = TcpListener::bind(addr)
        .await
        .map_err(|e| format!("cannot bind {addr}: {e}"))?;
    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("cannot read bound address: {e}"))?
        .port();
    let _instance = if !args.exit_on_stdin_eof {
        Some(instance::InstanceGuard::acquire(
            &args.data_dir,
            actual_port,
        )?)
    } else {
        None
    };

    let db = CoreDb::open(&args.data_dir)?;
    let (events_tx, _) = broadcast::channel::<String>(128);
    let http = kipivo_agent::provider::http_client()?;
    let shutdown = CancellationToken::new();
    let state = ServerState {
        port: actual_port,
        data_dir: args.data_dir.clone(),
        token: Arc::new(token),
        projects: Arc::new(Mutex::new(turn::ProjectCache::default())),
        db: Arc::new(Mutex::new(db)),
        events_tx,
        http,
        scheduler_wake: Arc::new(Notify::new()),
        desktop_owners: Arc::new(Mutex::new(HashMap::new())),
        active_foreground_turns: Arc::new(AtomicUsize::new(0)),
        active_tasks: Arc::new(Mutex::new(HashMap::new())),
        shutdown: shutdown.clone(),
    };
    let app = router(state.clone());

    if args.ready_stdout {
        let line = json!({ "ready": true, "port": actual_port });
        let mut out = io::stdout().lock();
        writeln!(out, "{line}").map_err(|e| format!("cannot emit readiness: {e}"))?;
        out.flush()
            .map_err(|e| format!("cannot flush readiness: {e}"))?;
    }

    tokio::spawn(scheduler::run(state.clone(), shutdown.clone()));
    if args.exit_on_stdin_eof {
        let notify = shutdown.clone();
        std::thread::spawn(move || {
            let mut stdin = io::stdin().lock();
            let mut buf = [0u8; 64];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        notify.cancel();
                        break;
                    }
                    Ok(_) => {}
                }
            }
        });
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown.cancelled().await;
        })
        .await
        .map_err(|e| format!("serve error: {e}"))
}

fn router(state: ServerState) -> Router {
    Router::new()
        .route("/health", get(health_handler))
        .route("/ws", get(ws_handler))
        .with_state(state)
}

fn check_local_headers(headers: &HeaderMap, port: u16) -> Result<(), StatusCode> {
    if headers.contains_key(header::ORIGIN) {
        return Err(StatusCode::FORBIDDEN);
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::FORBIDDEN)?;
    let expected_ip = format!("127.0.0.1:{port}");
    let expected_local = format!("localhost:{port}");
    if host != expected_ip && host != expected_local {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn check_bearer(headers: &HeaderMap, expected: &str) -> Result<(), StatusCode> {
    let raw = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let token = raw
        .strip_prefix("Bearer ")
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if !constant_time_eq(token.as_bytes(), expected.as_bytes()) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(())
}

async fn health_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Result<&'static str, StatusCode> {
    check_local_headers(&headers, state.port)?;
    Ok("kipivo")
}

async fn ws_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<impl IntoResponse, StatusCode> {
    check_local_headers(&headers, state.port)?;
    check_bearer(&headers, &state.token)?;
    Ok(ws
        .max_message_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, state)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn rejects_origin_and_bad_host_headers() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "127.0.0.1:4864".parse().unwrap());
        assert!(check_local_headers(&headers, 4864).is_ok());

        headers.insert(header::ORIGIN, "http://evil.example".parse().unwrap());
        assert_eq!(
            check_local_headers(&headers, 4864),
            Err(StatusCode::FORBIDDEN)
        );

        let mut bad_host = HeaderMap::new();
        bad_host.insert(header::HOST, "evil.example:4864".parse().unwrap());
        assert_eq!(
            check_local_headers(&bad_host, 4864),
            Err(StatusCode::FORBIDDEN)
        );
    }

    #[test]
    fn validates_bearer_token_in_constant_time() {
        let mut headers = HeaderMap::new();
        assert_eq!(
            check_bearer(&headers, "abc123"),
            Err(StatusCode::UNAUTHORIZED)
        );
        headers.insert(header::AUTHORIZATION, "Bearer wrong".parse().unwrap());
        assert_eq!(
            check_bearer(&headers, "abc123"),
            Err(StatusCode::UNAUTHORIZED)
        );
        headers.insert(header::AUTHORIZATION, "Bearer abc123".parse().unwrap());
        assert!(check_bearer(&headers, "abc123").is_ok());
    }

    #[test]
    fn concurrent_servers_reuse_the_same_token() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            let workers: Vec<_> = (0..8)
                .map(|_| {
                    scope.spawn(|| {
                        start.wait();
                        load_or_create_token(dir).unwrap()
                    })
                })
                .collect();
            let tokens: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
            assert!(tokens.iter().all(|t| t == &tokens[0]));
            assert!(read_token(dir).unwrap().is_some_and(|t| t == tokens[0]));
        });
    }

    #[test]
    fn generates_and_reuses_private_token() {
        let dir = std::env::temp_dir().join(format!("kipivo-serve-token-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let first = load_or_create_token(&dir).unwrap();
        assert_eq!(first.len(), 64);
        let second = load_or_create_token(&dir).unwrap();
        assert_eq!(first, second);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir_mode = fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            let file_mode = fs::metadata(dir.join(TOKEN_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(file_mode, 0o600);

            // Reject symlinked serve-token.
            let target = dir.join("other-secret");
            fs::write(&target, "0".repeat(64)).unwrap();
            fs::remove_file(dir.join(TOKEN_FILE)).unwrap();
            std::os::unix::fs::symlink(&target, dir.join(TOKEN_FILE)).unwrap();
            assert!(load_or_create_token(&dir).is_err());
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
