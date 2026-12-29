//! JSON-RPC method dispatch for `kipivo-core serve`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use super::connection::Connection;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use kipivo_agent::loop_runner::{TurnRequest, run_turn_with_steer};
use kipivo_agent::masking::SecretVault;
use kipivo_agent::provider::stream_completion;
use kipivo_agent::types::{ContentPart, Message as AgentMessage, ProviderConfig, Role, ToolSpec};
use kipivo_security::paths;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::turn::TurnTools;
use super::{MAX_READ_BYTES, PROTOCOL_VERSION, ServerState};
use crate::db::CoreDb;
use crate::storage::{self, UserSettings};
use crate::tasks::TaskStatus;

#[derive(Deserialize)]
pub(super) struct RpcRequest {
    id: Value,
    pub method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Serialize)]
pub(crate) struct RpcResponse {
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<RpcError>,
}

#[derive(Serialize)]
struct RpcError {
    code: &'static str,
    message: String,
}

#[derive(Deserialize)]
struct ReadParams {
    root: String,
    operation: String,
    #[serde(default)]
    target: String,
}

#[derive(Deserialize)]
struct DiffUnifiedParams {
    name: String,
    before: String,
    after: String,
}

#[derive(Deserialize)]
struct DiffCountParams {
    left: Vec<u32>,
    right: Vec<u32>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct TurnStartParams {
    pub run_id: String,
    #[serde(default)]
    pub root: Option<String>,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default)]
    pub broker_tools: Vec<ToolSpec>,
    pub providers: Vec<ProviderConfig>,
    pub messages: Vec<AgentMessage>,
}

#[derive(Deserialize)]
pub(crate) struct BrokerReplyFrame {
    pub(crate) broker_reply: BrokerReplyPayload,
}

#[derive(Deserialize)]
pub(crate) struct BrokerReplyPayload {
    pub(crate) call_id: String,
    #[serde(default)]
    pub(crate) result: Option<String>,
    #[serde(default)]
    pub(crate) error: Option<String>,
}

#[derive(Deserialize)]
struct FsUndoParams {
    id: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct HelloParams {
    #[serde(default)]
    client_kind: String,
    #[serde(default)]
    owner: String,
}

#[derive(Deserialize)]
struct SetOwnerParams {
    #[serde(default)]
    owner: String,
}

#[derive(Deserialize)]
struct RoutineCreateParams {
    title: String,
    prompt: String,
    #[serde(default)]
    project: String,
    #[serde(default)]
    owner: String,
    schedule: String,
    #[serde(default)]
    timezone: String,
    #[serde(default = "default_coalesce")]
    missed_run_policy: String,
    #[serde(default)]
    provider: String,
    #[serde(default = "default_run_after_quit")]
    run_after_quit: bool,
}

fn default_coalesce() -> String {
    "coalesce".into()
}

fn default_run_after_quit() -> bool {
    true
}

#[derive(Deserialize)]
struct RoutineIdParams {
    id: String,
    #[serde(default, alias = "cancelActive")]
    cancel_active: bool,
}

#[derive(Deserialize)]
struct RoutineRunsParams {
    id: String,
    #[serde(default = "default_runs_limit")]
    limit: usize,
}

fn default_runs_limit() -> usize {
    12
}

#[derive(Deserialize)]
struct TaskCancelParams {
    id: String,
    #[serde(default, alias = "expectedRevision")]
    expected_revision: Option<u64>,
}

#[derive(Deserialize)]
struct RoutinePreviewParams {
    schedule: String,
    #[serde(default)]
    timezone: String,
    #[serde(default = "default_coalesce")]
    missed_run_policy: String,
    #[serde(default = "default_preview_count")]
    count: usize,
}

fn default_preview_count() -> usize {
    3
}

#[derive(Deserialize)]
struct HistorySaveParams {
    chat_id: String,
    #[serde(default)]
    project: String,
    title: String,
    role: String,
    body: String,
}

#[derive(Deserialize)]
struct HistoryListParams {
    #[serde(default = "default_list_limit")]
    limit: usize,
}

fn default_list_limit() -> usize {
    50
}

#[derive(Deserialize)]
struct HistorySearchParams {
    query: String,
    #[serde(default = "default_search_limit")]
    limit: usize,
}

fn default_search_limit() -> usize {
    20
}

#[derive(Deserialize)]
struct TurnStopParams {
    run_id: String,
}

#[derive(Deserialize)]
struct TurnSteerParams {
    run_id: String,
    text: String,
}

#[derive(Deserialize)]
struct FsReadParams {
    root: String,
    path: String,
}

#[derive(Deserialize)]
struct FsWriteParams {
    root: String,
    path: String,
    text: String,
    #[serde(default)]
    expected_sha256: Option<String>,
}

#[derive(Deserialize)]
struct TaskCreateParams {
    title: String,
    prompt: String,
    #[serde(default)]
    project: String,
    #[serde(default)]
    owner: String,
    #[serde(default)]
    schedule: Option<String>,
    #[serde(default)]
    request_id: Option<String>,
    #[serde(default)]
    provider: String,
    #[serde(default)]
    priority: i32,
    #[serde(default = "default_run_after_quit")]
    run_after_quit: bool,
    #[serde(default)]
    scheduled_for: u64,
}

#[derive(Deserialize)]
struct TaskTransitionParams {
    id: String,
    status: TaskStatus,
    #[serde(default)]
    expected_revision: Option<u64>,
    #[serde(default)]
    result: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

type RpcResult = Result<Value, (&'static str, String)>;

fn parse_params<T: DeserializeOwned>(
    params: Value,
    label: &str,
) -> Result<T, (&'static str, String)> {
    serde_json::from_value(params)
        .map_err(|_| ("invalid_params", format!("invalid {label} parameters")))
}

async fn with_db<T, F>(
    db: &Arc<Mutex<CoreDb>>,
    code: &'static str,
    f: F,
) -> Result<T, (&'static str, String)>
where
    T: Send + 'static,
    F: FnOnce(&CoreDb) -> Result<T, String> + Send + 'static,
{
    let db = db.clone();
    tokio::task::spawn_blocking(move || {
        let guard = db.lock().map_err(|_| "db poisoned".to_string())?;
        f(&guard)
    })
    .await
    .map_err(|_| (code, "db task panicked".to_string()))?
    .map_err(|msg| {
        if msg.starts_with("conflict:") {
            ("conflict", msg)
        } else {
            (code, msg)
        }
    })
}

pub(super) fn emit_event(state: &ServerState, event: &str, data: Value) {
    if let Ok(encoded) = serde_json::to_string(&json!({ "event": event, "data": data })) {
        let _ = state.events_tx.send(encoded);
    }
}

fn valid_git_arg(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && !s.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n')
}

fn valid_checkout_arg(s: &str) -> bool {
    valid_git_arg(s)
        && !Path::new(s)
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
}

fn resolve_worktree_checkout(canonical_root: &Path, checkout: &str) -> Result<PathBuf, String> {
    if !valid_checkout_arg(checkout) {
        return Err("invalid checkout path".into());
    }
    let root_parent = canonical_root
        .parent()
        .ok_or("project root has no parent directory")?;
    let allowed_base = root_parent.join(".kipivo-worktrees");
    let raw_path = Path::new(checkout);
    let rel = if raw_path.is_absolute() {
        raw_path
            .strip_prefix(&allowed_base)
            .map_err(|_| "checkout path must be inside .kipivo-worktrees".to_string())?
    } else {
        raw_path
    };

    let mut target = allowed_base.clone();
    let mut depth = 0usize;
    if let Ok(meta) = fs::symlink_metadata(&allowed_base)
        && meta.file_type().is_symlink()
    {
        return Err("worktree base directory cannot be a symlink".into());
    }
    for comp in rel.components() {
        match comp {
            std::path::Component::Normal(seg) => {
                let name = seg.to_str().ok_or("non-utf8 checkout segment")?;
                if paths::is_blocked_name(name) {
                    return Err("checkout path contains blocked segment".into());
                }
                target.push(seg);
                depth += 1;
                if let Ok(meta) = fs::symlink_metadata(&target)
                    && meta.file_type().is_symlink()
                {
                    return Err("symlinks are not permitted in checkout path".into());
                }
            }
            _ => return Err("invalid checkout path component".into()),
        }
    }
    if depth == 0 || !target.starts_with(&allowed_base) {
        return Err("checkout path must point to a subdirectory inside .kipivo-worktrees".into());
    }
    Ok(target)
}

impl RpcResponse {
    pub(super) fn invalid() -> Self {
        Self {
            id: Value::Null,
            result: None,
            error: Some(RpcError {
                code: "invalid_request",
                message: "malformed JSON-RPC request".into(),
            }),
        }
    }

    pub(super) fn busy(req: RpcRequest) -> Self {
        Self {
            id: req.id,
            result: None,
            error: Some(RpcError {
                code: "busy",
                message: "core request queue full".into(),
            }),
        }
    }
}

pub(super) async fn dispatch(
    state: &ServerState,
    req: RpcRequest,
    connection: &Arc<Connection>,
) -> RpcResponse {
    let id = req.id;
    match dispatch_method(state, &req.method, req.params, connection).await {
        Ok(result) => RpcResponse {
            id,
            result: Some(result),
            error: None,
        },
        Err((code, message)) => RpcResponse {
            id,
            result: None,
            error: Some(RpcError { code, message }),
        },
    }
}

async fn dispatch_method(
    state: &ServerState,
    method: &str,
    params: Value,
    connection: &Arc<Connection>,
) -> RpcResult {
    match method {
        "hello" => {
            if let Ok(p) = serde_json::from_value::<HelloParams>(params)
                && p.client_kind == "desktop"
            {
                connection.set_desktop_owner(state, p.owner);
            }
            let sandbox = if cfg!(target_os = "macos") {
                "seatbelt"
            } else {
                "none"
            };
            Ok(json!({
                "version": env!("CARGO_PKG_VERSION"),
                "protocol": PROTOCOL_VERSION,
                "sandbox": sandbox,
            }))
        }
        "client.set_owner" => {
            let p: SetOwnerParams = parse_params(params, "client.set_owner")?;
            connection.set_desktop_owner(state, p.owner);
            Ok(json!({ "ok": true }))
        }
        "client.clear_owner" => {
            connection.clear_desktop_owner(state);
            Ok(json!({ "ok": true }))
        }
        "scheduler.wake" => {
            state.scheduler_wake.notify_one();
            Ok(json!({ "woken": true }))
        }
        "server.shutdown" => {
            state.shutdown.cancel();
            Ok(json!({ "shuttingDown": true }))
        }
        "read" => {
            let p: ReadParams = parse_params(params, "read")?;
            let projects = state.projects.clone();
            let raw = tokio::task::spawn_blocking(move || {
                let mut guard = projects
                    .lock()
                    .map_err(|_| "project cache poisoned".to_string())?;
                guard.query(Path::new(&p.root), &p.operation, &p.target)
            })
            .await
            .map_err(|_| ("internal_error", "read task panicked".into()))?
            .map_err(|msg| ("read_failed", msg))?;
            let truncated = raw.len() > MAX_READ_BYTES;
            let slice = if truncated {
                &raw[..MAX_READ_BYTES]
            } else {
                &raw
            };
            Ok(json!({
                "data": BASE64.encode(slice),
                "truncated": truncated,
            }))
        }
        "diff.unified" => {
            let p: DiffUnifiedParams = parse_params(params, "diff.unified")?;
            Ok(json!({
                "diff": kipivo_git::diff::unified(&p.name, &p.before, &p.after),
            }))
        }
        "diff.count" => {
            let p: DiffCountParams = parse_params(params, "diff.count")?;
            match kipivo_git::diff::count(&p.left, &p.right) {
                Some((added, removed)) => Ok(json!({
                    "added": added,
                    "removed": removed,
                    "counted": true,
                })),
                None => Ok(json!({
                    "added": 0,
                    "removed": 0,
                    "counted": false,
                })),
            }
        }
        "turn.start" => {
            let p: TurnStartParams = parse_params(params, "turn.start")?;
            if p.run_id.is_empty() || p.providers.is_empty() {
                return Err(("invalid_params", "run_id and providers are required".into()));
            }
            if p.broker_tools.len() > 32
                || (p.allow_write && !p.broker_tools.is_empty())
                || p.broker_tools.iter().enumerate().any(|(i, tool)| {
                    tool.name.is_empty()
                        || tool.name.len() > 64
                        || matches!(
                            tool.name.as_str(),
                            "read_file"
                                | "files"
                                | "search"
                                | "git_summary"
                                | "list_directory"
                                | "outline"
                                | "find_definition"
                                | "find_references"
                        )
                        || tool.parameters["type"] != "object"
                        || p.broker_tools[..i]
                            .iter()
                            .any(|prior| prior.name == tool.name)
                })
            {
                return Err(("invalid_params", "invalid desktop tool definitions".into()));
            }
            let run = connection
                .register(&p.run_id)
                .map_err(|message| ("conflict", message.into()))?;
            let connection = connection.clone();
            let http = state.http.clone();
            let executor = TurnTools {
                run_id: p.run_id.clone(),
                root: p.root.filter(|r| !r.is_empty()).map(PathBuf::from),
                allow_write: p.allow_write,
                broker_tools: p.broker_tools,
                projects: state.projects.clone(),
                db: state.db.clone(),
                broker: Some(connection.clone()),
            };
            let request = TurnRequest {
                run_id: p.run_id.clone(),
                providers: p.providers,
                messages: p.messages,
                tools: executor.specs(),
            };
            state
                .active_foreground_turns
                .fetch_add(1, Ordering::Relaxed);
            let fg_counter = state.active_foreground_turns.clone();
            let fg_wake = state.scheduler_wake.clone();
            tokio::spawn(async move {
                struct ForegroundTurnGuard {
                    counter: Arc<AtomicUsize>,
                    wake: Arc<tokio::sync::Notify>,
                }
                impl Drop for ForegroundTurnGuard {
                    fn drop(&mut self) {
                        if self.counter.fetch_sub(1, Ordering::Relaxed) == 1 {
                            self.wake.notify_one();
                        }
                    }
                }
                let _fg_guard = ForegroundTurnGuard {
                    counter: fg_counter,
                    wake: fg_wake,
                };
                let _ = run_turn_with_steer(
                    &http,
                    request,
                    &executor,
                    |event| connection.send(json!({ "event": "turn.event", "data": event })),
                    run.cancel.clone(),
                    Some(run.steer.clone()),
                )
                .await;
            });
            Ok(json!({ "started": true, "run_id": p.run_id }))
        }
        "turn.stop" => {
            let p: TurnStopParams = parse_params(params, "turn.stop")?;
            let stopped = connection.stop(&p.run_id);
            Ok(json!({ "stopped": stopped }))
        }
        "turn.steer" => {
            let p: TurnSteerParams = parse_params(params, "turn.steer")?;
            let steered = connection
                .steer(&p.run_id, p.text)
                .map_err(|message| ("invalid_params", message.into()))?;
            Ok(json!({ "steered": steered }))
        }
        "provider.probe" => {
            let provider: ProviderConfig = parse_params(params, "provider.probe")?;
            let start = std::time::Instant::now();
            let mut vault = SecretVault::new();
            let messages = vec![AgentMessage::text(Role::User, "Reply OK.")];
            let probe = tokio::time::timeout(
                std::time::Duration::from_secs(15),
                stream_completion(&state.http, &provider, &messages, &[], &mut vault, |_| {
                    std::future::ready(Ok(()))
                }),
            )
            .await
            .map_err(|_| ("probe_timeout", "provider probe timed out".into()))?
            .map_err(|err| ("probe_failed", err.message))?;

            let has_text = probe
                .content
                .iter()
                .any(|p| matches!(p, ContentPart::Text { text } if !text.trim().is_empty()));
            if !has_text {
                return Err(("probe_failed", "empty probe reply".into()));
            }
            Ok(json!({
                "ok": true,
                "latency_ms": start.elapsed().as_millis() as u64,
            }))
        }
        "fs.read" => {
            let p: FsReadParams = parse_params(params, "fs.read")?;
            let snap = tokio::task::spawn_blocking(move || {
                storage::read_project_file(Path::new(&p.root), &p.path)
            })
            .await
            .map_err(|_| ("fs_read_failed", "read task panicked".into()))?
            .map_err(|msg| ("fs_read_failed", msg))?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "fs.write" => {
            let p: FsWriteParams = parse_params(params, "fs.write")?;
            let result = with_db(&state.db, "fs_write_failed", move |db| {
                db.write_file(
                    Path::new(&p.root),
                    &p.path,
                    &p.text,
                    p.expected_sha256.as_deref(),
                )
            })
            .await?;
            Ok(json!(result))
        }
        "fs.undo" => {
            let p: FsUndoParams = parse_params(params, "fs.undo")?;
            let restored = with_db(&state.db, "fs_undo_failed", move |db| db.undo_write(&p.id))
                .await?
                .ok_or_else(|| ("not_found", "undo batch not found".into()))?;
            Ok(json!({ "restored": restored }))
        }
        "settings.get" => {
            let s = with_db(&state.db, "settings_read_failed", |db| db.load_settings()).await?;
            Ok(serde_json::to_value(s).unwrap_or(Value::Null))
        }
        "settings.patch" => {
            let patch = parse_params(params, "settings.patch")?;
            let saved = with_db(&state.db, "settings_write_failed", move |db| {
                db.patch_settings(patch)
            })
            .await?;
            Ok(json!(saved))
        }
        "settings.set" => {
            let s: UserSettings = parse_params(params, "settings")?;
            let saved = with_db(&state.db, "settings_write_failed", move |db| {
                db.save_settings(&s)
            })
            .await?;
            Ok(serde_json::to_value(saved).unwrap_or(Value::Null))
        }
        "tasks.list" => {
            let snap = with_db(&state.db, "internal_error", |db| db.list_tasks()).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "tasks.create" => {
            let p: TaskCreateParams = parse_params(params, "tasks.create")?;
            let result = with_db(&state.db, "tasks_create_failed", move |db| {
                db.create_task_with_options(
                    p.title,
                    p.prompt,
                    p.project,
                    p.schedule,
                    p.request_id,
                    p.owner,
                    p.provider,
                    p.priority,
                    p.run_after_quit,
                    p.scheduled_for,
                    None,
                )
            })
            .await?;
            if result.created {
                emit_event(
                    state,
                    "tasks.changed",
                    json!({"revision":result.revision, "taskId": result.task.id}),
                );
                state.scheduler_wake.notify_one();
            }
            Ok(json!(result))
        }
        "tasks.cancel" => {
            let p: TaskCancelParams = parse_params(params, "tasks.cancel")?;
            let interrupted = state.cancel_active_task(&p.id);
            let (task, revision) = with_db(&state.db, "tasks_cancel_failed", move |db| {
                db.transition_task_with_kind(
                    &p.id,
                    TaskStatus::Cancelled,
                    p.expected_revision,
                    None,
                    None,
                    Some("cancelled".into()),
                )
            })
            .await?;
            emit_event(
                state,
                "tasks.changed",
                json!({"revision": revision, "taskId": task.id, "status": "cancelled"}),
            );
            state.scheduler_wake.notify_one();
            Ok(json!({ "revision": revision, "task": task, "interrupted": interrupted }))
        }
        "tasks.update" => {
            let p: TaskTransitionParams = parse_params(params, "tasks.update")?;
            if p.status == TaskStatus::Cancelled {
                state.cancel_active_task(&p.id);
            }
            let (task, revision) = with_db(&state.db, "tasks_update_failed", move |db| {
                db.transition_task(&p.id, p.status, p.expected_revision, p.result, p.error)
            })
            .await?;
            emit_event(
                state,
                "tasks.changed",
                json!({"revision":revision, "taskId": task.id}),
            );
            state.scheduler_wake.notify_one();
            Ok(json!({ "revision": revision, "task": task }))
        }
        "tasks.clear_completed" => {
            let (cleared, revision) = with_db(&state.db, "tasks_clear_failed", |db| {
                db.clear_completed_tasks()
            })
            .await?;
            let data = json!({ "revision": revision, "cleared": cleared });
            if cleared > 0 {
                emit_event(state, "tasks.changed", data.clone());
            }
            Ok(data)
        }
        "routines.list" => {
            let routines =
                with_db(&state.db, "routines_list_failed", |db| db.list_routines()).await?;
            Ok(json!({ "routines": routines }))
        }
        "routines.runs" => {
            let p: RoutineRunsParams = parse_params(params, "routines.runs")?;
            let runs = with_db(&state.db, "routines_runs_failed", move |db| {
                db.list_routine_runs(&p.id, p.limit)
            })
            .await?;
            Ok(json!({ "runs": runs }))
        }
        "routines.create" => {
            let p: RoutineCreateParams = parse_params(params, "routines.create")?;
            let routine = with_db(&state.db, "routines_create_failed", move |db| {
                db.create_routine_with_options(
                    p.title,
                    p.prompt,
                    p.project,
                    p.owner,
                    p.schedule,
                    p.timezone,
                    p.missed_run_policy,
                    p.provider,
                    p.run_after_quit,
                )
            })
            .await?;
            emit_event(
                state,
                "routines.changed",
                json!({ "routineId": routine.id }),
            );
            state.scheduler_wake.notify_one();
            Ok(serde_json::to_value(routine).unwrap_or(Value::Null))
        }
        "routines.pause" => {
            let p: RoutineIdParams = parse_params(params, "routines.pause")?;
            let routine_id = p.id.clone();
            let updated = with_db(&state.db, "routines_pause_failed", move |db| {
                let updated = db.set_routine_enabled(&p.id, false)?;
                if updated.is_some() {
                    let _ = db.cancel_routine_queued_tasks(&p.id)?;
                }
                Ok(updated)
            })
            .await?
            .ok_or_else(|| ("not_found", "routine not found".into()))?;
            if p.cancel_active {
                state.cancel_active_routine_tasks(&routine_id);
            }
            emit_event(
                state,
                "routines.changed",
                json!({ "routineId": updated.id }),
            );
            state.scheduler_wake.notify_one();
            Ok(serde_json::to_value(updated).unwrap_or(Value::Null))
        }
        "routines.resume" => {
            let p: RoutineIdParams = parse_params(params, "routines.resume")?;
            let updated = with_db(&state.db, "routines_resume_failed", move |db| {
                db.set_routine_enabled(&p.id, true)
            })
            .await?
            .ok_or_else(|| ("not_found", "routine not found".into()))?;
            emit_event(
                state,
                "routines.changed",
                json!({ "routineId": updated.id }),
            );
            state.scheduler_wake.notify_one();
            Ok(serde_json::to_value(updated).unwrap_or(Value::Null))
        }
        "routines.run" => {
            let p: RoutineIdParams = parse_params(params, "routines.run")?;
            let created = with_db(&state.db, "routines_run_failed", move |db| {
                db.trigger_routine_now(&p.id)
            })
            .await?;
            emit_event(
                state,
                "tasks.changed",
                json!({ "revision": created.revision, "taskId": created.task.id }),
            );
            emit_event(
                state,
                "routines.changed",
                json!({ "routineId": created.task.routine_id }),
            );
            state.scheduler_wake.notify_one();
            Ok(json!(created))
        }
        "routines.preview" => {
            let p: RoutinePreviewParams = parse_params(params, "routines.preview")?;
            let rule = crate::schedule::ScheduleRule::parse(
                &p.schedule,
                &p.timezone,
                &p.missed_run_policy,
            )
            .map_err(|msg| ("invalid_params", msg))?;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let next_runs = rule
                .preview(now, p.count)
                .map_err(|msg| ("invalid_params", msg))?;
            Ok(json!({ "rule": rule, "nextRuns": next_runs }))
        }
        "routines.delete" => {
            let p: RoutineIdParams = parse_params(params, "routines.delete")?;
            let id = p.id.clone();
            let deleted = with_db(&state.db, "routines_delete_failed", move |db| {
                let _ = db.cancel_routine_queued_tasks(&p.id)?;
                db.delete_routine(&p.id)
            })
            .await?;
            if p.cancel_active {
                state.cancel_active_routine_tasks(&id);
            }
            if deleted {
                emit_event(state, "routines.changed", json!({ "routineId": id }));
                state.scheduler_wake.notify_one();
            }
            Ok(json!({ "deleted": deleted }))
        }
        "history.save" => {
            let p: HistorySaveParams = parse_params(params, "history.save")?;
            let chat = with_db(&state.db, "history_save_failed", move |db| {
                db.save_chat_message(&p.chat_id, &p.project, &p.title, &p.role, &p.body)
            })
            .await?;
            Ok(serde_json::to_value(chat).unwrap_or(Value::Null))
        }
        "history.list" => {
            let p: HistoryListParams =
                serde_json::from_value(params).unwrap_or(HistoryListParams { limit: 50 });
            let chats = with_db(&state.db, "history_list_failed", move |db| {
                db.list_chats(p.limit)
            })
            .await?;
            Ok(json!({ "chats": chats }))
        }
        "history.search" => {
            let p: HistorySearchParams = parse_params(params, "history.search")?;
            let hits = with_db(&state.db, "history_search_failed", move |db| {
                db.search_chats(&p.query, p.limit)
            })
            .await?;
            Ok(json!({ "hits": hits }))
        }
        "worktree.create" => {
            let root = params.get("root").and_then(Value::as_str).unwrap_or("");
            let branch = params.get("branch").and_then(Value::as_str).unwrap_or("");
            let checkout = params.get("checkout").and_then(Value::as_str).unwrap_or("");
            let base = params.get("base").and_then(Value::as_str).unwrap_or("HEAD");
            if !valid_git_arg(root) || !valid_git_arg(branch) || !valid_git_arg(base) {
                return Err((
                    "invalid_params",
                    "valid root, branch, base, and checkout are required".into(),
                ));
            }
            let canonical = paths::canonical_root(root).map_err(|msg| ("invalid_root", msg))?;
            let checkout_path = resolve_worktree_checkout(&canonical, checkout)
                .map_err(|msg| ("invalid_params", msg))?;
            let checkout_display = checkout_path.to_string_lossy().to_string();
            let (b_own, c_own, base_own) = (
                branch.to_string(),
                checkout_display.clone(),
                base.to_string(),
            );
            let status = tokio::task::spawn_blocking(move || {
                if let Some(parent) = checkout_path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                std::process::Command::new("git")
                    .current_dir(&canonical)
                    .args([
                        "-c",
                        "core.hooksPath=/dev/null",
                        "-c",
                        "core.fsmonitor=false",
                        "worktree",
                        "add",
                        "-b",
                        &b_own,
                        "--",
                        &c_own,
                        &base_own,
                    ])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
            })
            .await
            .map_err(|_| ("worktree_create_failed", "worktree task panicked".into()))?
            .map_err(|e| {
                (
                    "worktree_create_failed",
                    format!("failed to invoke git: {e}"),
                )
            })?;
            if !status.success() {
                return Err(("worktree_create_failed", "git worktree add failed".into()));
            }
            Ok(json!({ "created": true, "checkout": checkout_display, "branch": branch }))
        }
        "worktree.cleanup" => {
            let root = params.get("root").and_then(Value::as_str).unwrap_or("");
            let checkout = params.get("checkout").and_then(Value::as_str).unwrap_or("");
            if !valid_git_arg(root) {
                return Err((
                    "invalid_params",
                    "valid root and checkout are required".into(),
                ));
            }
            let canonical = paths::canonical_root(root).map_err(|msg| ("invalid_root", msg))?;
            let checkout_path = resolve_worktree_checkout(&canonical, checkout)
                .map_err(|msg| ("invalid_params", msg))?;
            let c_own = checkout_path.to_string_lossy().to_string();
            let status = tokio::task::spawn_blocking(move || {
                std::process::Command::new("git")
                    .current_dir(&canonical)
                    .args([
                        "-c",
                        "core.hooksPath=/dev/null",
                        "-c",
                        "core.fsmonitor=false",
                        "worktree",
                        "remove",
                        "--",
                        &c_own,
                    ])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
            })
            .await
            .map_err(|_| {
                (
                    "worktree_cleanup_failed",
                    "worktree cleanup task panicked".into(),
                )
            })?
            .map_err(|e| {
                (
                    "worktree_cleanup_failed",
                    format!("failed to invoke git: {e}"),
                )
            })?;
            if !status.success() {
                return Err((
                    "worktree_cleanup_failed",
                    "git worktree remove failed".into(),
                ));
            }
            Ok(json!({ "removed": true }))
        }
        "providers.list" => {
            let dir = state.data_dir.clone();
            let list = tokio::task::spawn_blocking(move || crate::providers::list_public(&dir))
                .await
                .map_err(|_| ("providers_list_failed", "providers task panicked".into()))?
                .map_err(|msg| ("providers_list_failed", msg))?;
            Ok(json!({ "providers": list }))
        }
        "providers.remove" => {
            let selector = params
                .get("id")
                .or_else(|| params.get("selector"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if selector.is_empty() {
                return Err(("invalid_params", "id or selector is required".into()));
            }
            let dir = state.data_dir.clone();
            let removed = tokio::task::spawn_blocking(move || {
                crate::providers::remove_provider(&dir, &selector)
            })
            .await
            .map_err(|_| ("providers_remove_failed", "providers task panicked".into()))?
            .map_err(|msg| ("providers_remove_failed", msg))?;
            Ok(json!({ "removed": removed }))
        }
        _ => Err(("method_not_found", format!("unknown method: {method}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_worktree_checkout_confines_to_worktrees_dir() {
        let base = std::env::temp_dir().join(format!("kipivo-wt-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let project = base.join("my-repo");
        fs::create_dir_all(&project).unwrap();
        let canonical = fs::canonicalize(&project).unwrap();
        let allowed_base = canonical.parent().unwrap().join(".kipivo-worktrees");

        // Relative path is confined under <parent>/.kipivo-worktrees
        let rel = resolve_worktree_checkout(&canonical, "my-repo/wt-1").unwrap();
        assert_eq!(rel, allowed_base.join("my-repo/wt-1"));

        // Absolute path inside <parent>/.kipivo-worktrees is allowed
        let abs_ok = allowed_base.join("my-repo/wt-2");
        let resolved = resolve_worktree_checkout(&canonical, abs_ok.to_str().unwrap()).unwrap();
        assert_eq!(resolved, abs_ok);

        // Arbitrary absolute path outside .kipivo-worktrees is rejected
        assert!(resolve_worktree_checkout(&canonical, "/tmp/evil-wt").is_err());
        // Traversal, flags, empty, and blocked segments are rejected
        assert!(resolve_worktree_checkout(&canonical, "../escape").is_err());
        assert!(resolve_worktree_checkout(&canonical, "-evil").is_err());
        assert!(resolve_worktree_checkout(&canonical, "").is_err());
        assert!(resolve_worktree_checkout(&canonical, ".git/hooks").is_err());

        #[cfg(unix)]
        {
            fs::create_dir_all(&allowed_base).unwrap();
            let outside = base.join("outside");
            fs::create_dir_all(&outside).unwrap();
            std::os::unix::fs::symlink(&outside, allowed_base.join("link-wt")).unwrap();
            assert!(resolve_worktree_checkout(&canonical, "link-wt/sub").is_err());
        }

        let _ = fs::remove_dir_all(&base);
    }
}
