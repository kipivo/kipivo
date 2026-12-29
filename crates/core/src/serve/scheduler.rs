//! Background routine scheduler and durable task worker for `kipivo-core serve`.
//!
//! Runs inside the single `kipivo-core serve` daemon:
//! - Wakes immediately on RPC mutations, foreground turn completion, or desktop
//!   owner presence changes via `Notify`.
//! - Sleeps precisely until the earliest upcoming routine or scheduled task
//!   deadline (wall-clock based, max 30s idle sleep for sleep/wake resilience).
//! - Executes up to `MAX_CONCURRENT_TASKS` tasks concurrently with per-routine
//!   mutual exclusion, manual-run priority, and bounded foreground-turn yield.

use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kipivo_agent::loop_runner::{TurnRequest, run_turn};
use kipivo_agent::types::{Message as AgentMessage, Role};
use kipivo_security::paths;
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::rpc::emit_event;
use super::turn::TurnTools;
use super::{ActiveTaskHandle, ServerState};
use crate::providers;
use crate::tasks::{TaskRecord, TaskStatus};

const MAX_CONCURRENT_TASKS: usize = 2;
const MAX_IDLE_SLEEP: Duration = Duration::from_secs(30);
const FOREGROUND_YIELD_POLL: Duration = Duration::from_secs(5);
const MAX_FOREGROUND_DEFER: Duration = Duration::from_secs(60);
const TASK_EXECUTION_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MAX_RESULT_BYTES: usize = 256 * 1024;
const BACKGROUND_SYSTEM_PROMPT: &str = "You are Kipivo running a scheduled background task. You have read-only project access and no shell, browser, or write permissions. Be concise, accurate, and grounded in what you read.";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) async fn run(state: ServerState, shutdown: CancellationToken) {
    let db = state.db.clone();
    let recovered = tokio::task::spawn_blocking(move || {
        db.lock()
            .ok()
            .and_then(|d| d.recover_interrupted_tasks().ok())
            .unwrap_or(0)
    })
    .await
    .unwrap_or(0);
    if recovered > 0 {
        emit_event(
            &state,
            "tasks.changed",
            json!({ "recoveredInterrupted": recovered }),
        );
    }

    let mut deferred_since: Option<Instant> = None;

    loop {
        if shutdown.is_cancelled() {
            break;
        }
        let online_owners = state.online_desktop_owners();
        let now = now_ms();

        // 1. Dispatch any due routines into the durable task queue.
        let db = state.db.clone();
        let owners_for_dispatch = online_owners.clone();
        let spawned = tokio::task::spawn_blocking(move || {
            db.lock()
                .ok()
                .and_then(|d| d.dispatch_due_routines(now, &owners_for_dispatch).ok())
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        if !spawned.is_empty() {
            for item in &spawned {
                emit_event(
                    &state,
                    "tasks.changed",
                    json!({
                        "revision": item.revision,
                        "taskId": item.task.id,
                        "status": item.task.status,
                    }),
                );
            }
            emit_event(
                &state,
                "routines.changed",
                json!({ "dispatched": spawned.len() }),
            );
        }

        // 2. Claim due queued tasks up to MAX_CONCURRENT_TASKS.
        let mut claimed_any = false;
        let mut deferred_for_foreground = false;
        loop {
            let (active_count, active_routines) = state
                .active_tasks
                .lock()
                .map(|map| {
                    let routines: HashSet<String> =
                        map.values().filter_map(|h| h.routine_id.clone()).collect();
                    (map.len(), routines)
                })
                .unwrap_or_default();
            if active_count >= MAX_CONCURRENT_TASKS {
                break;
            }

            let fg_busy = state.active_foreground_turns.load(Ordering::Relaxed) > 0;
            let allow_auto = if !fg_busy {
                deferred_since = None;
                true
            } else {
                let start = *deferred_since.get_or_insert_with(Instant::now);
                start.elapsed() >= MAX_FOREGROUND_DEFER
            };
            let min_priority = if allow_auto { 0 } else { 1 };

            let db = state.db.clone();
            let claimed = tokio::task::spawn_blocking(move || {
                db.lock()
                    .ok()
                    .and_then(|d| {
                        d.claim_next_due_task(now, min_priority, &active_routines)
                            .ok()
                    })
                    .flatten()
            })
            .await
            .ok()
            .flatten();

            let Some((task, rev)) = claimed else {
                if !allow_auto {
                    deferred_for_foreground = true;
                }
                break;
            };

            claimed_any = true;
            if task.priority == 0 {
                deferred_since = None;
            }
            spawn_task_worker(state.clone(), shutdown.child_token(), task, rev);
        }

        if claimed_any {
            continue;
        }

        // 3. Sleep precisely until the next deadline or an RPC/turn wakeup.
        let db = state.db.clone();
        let next_due = tokio::task::spawn_blocking(move || {
            db.lock()
                .ok()
                .and_then(|d| d.next_scheduler_deadline(&online_owners).ok())
                .flatten()
        })
        .await
        .ok()
        .flatten();

        let sleep_for = if deferred_for_foreground {
            FOREGROUND_YIELD_POLL
        } else {
            match next_due {
                Some(due) if due <= now => Duration::from_millis(50),
                Some(due) => Duration::from_millis((due - now) as u64).min(MAX_IDLE_SLEEP),
                None => MAX_IDLE_SLEEP,
            }
        };

        tokio::select! {
            _ = shutdown.cancelled() => break,
            _ = state.scheduler_wake.notified() => {}
            _ = tokio::time::sleep(sleep_for) => {}
        }
    }
}

fn spawn_task_worker(state: ServerState, cancel: CancellationToken, task: TaskRecord, rev: u64) {
    emit_event(
        &state,
        "tasks.changed",
        json!({
            "revision": rev,
            "taskId": task.id,
            "routineId": task.routine_id,
            "status": "running",
        }),
    );
    if let Ok(mut map) = state.active_tasks.lock() {
        map.insert(
            task.id.clone(),
            ActiveTaskHandle {
                owner: task.owner.clone(),
                routine_id: task.routine_id.clone(),
                run_after_quit: task.run_after_quit,
                cancel: cancel.clone(),
            },
        );
    }

    tokio::spawn(async move {
        let outcome = execute_task(&state, &task, cancel.clone()).await;
        if let Ok(mut map) = state.active_tasks.lock() {
            map.remove(&task.id);
        }
        let owner_offline =
            !task.run_after_quit && !state.online_desktop_owners().contains(&task.owner);
        let (final_status, result, error, failure_kind) = match outcome {
            Ok(text) => (
                TaskStatus::Completed,
                Some(truncate_utf8(text, MAX_RESULT_BYTES)),
                None,
                None,
            ),
            Err(TaskOutcomeError::Cancelled) => {
                let kind = if owner_offline {
                    "client_disconnected"
                } else {
                    "cancelled"
                };
                (TaskStatus::Cancelled, None, None, Some(kind.to_string()))
            }
            Err(TaskOutcomeError::Timeout) => (
                TaskStatus::Failed,
                None,
                Some("background task timed out".into()),
                Some("timeout".to_string()),
            ),
            Err(TaskOutcomeError::Failed(msg)) => (
                TaskStatus::Failed,
                None,
                Some(msg),
                Some("provider_error".to_string()),
            ),
        };
        let db = state.db.clone();
        let task_id = task.id.clone();
        let expected_rev = task.revision;
        let updated = tokio::task::spawn_blocking(move || {
            db.lock().ok().and_then(|d| {
                d.transition_task_with_kind(
                    &task_id,
                    final_status,
                    Some(expected_rev),
                    result,
                    error,
                    failure_kind,
                )
                .ok()
            })
        })
        .await
        .ok()
        .flatten();
        if let Some((done_task, done_rev)) = updated {
            emit_event(
                &state,
                "tasks.changed",
                json!({
                    "revision": done_rev,
                    "taskId": done_task.id,
                    "routineId": done_task.routine_id,
                    "status": done_task.status,
                    "failureKind": done_task.failure_kind,
                }),
            );
        }
        state.scheduler_wake.notify_one();
    });
}

enum TaskOutcomeError {
    Cancelled,
    Timeout,
    Failed(String),
}

async fn execute_task(
    state: &ServerState,
    task: &TaskRecord,
    cancel: CancellationToken,
) -> Result<String, TaskOutcomeError> {
    if cancel.is_cancelled() {
        return Err(TaskOutcomeError::Cancelled);
    }

    let data_dir = state.data_dir.clone();
    let db = state.db.clone();
    let requested_provider = task.provider.clone();
    let (chain, instructions) = tokio::task::spawn_blocking(move || {
        let settings = db
            .lock()
            .ok()
            .and_then(|d| d.load_settings().ok())
            .unwrap_or_default();
        let selector = if !requested_provider.is_empty() {
            Some(requested_provider.as_str())
        } else if !settings.default_source.is_empty() {
            Some(settings.default_source.as_str())
        } else {
            None
        };
        let (_, chain) = providers::resolve_chain(&data_dir, selector)?;
        Ok::<_, String>((chain, settings.custom_instructions))
    })
    .await
    .map_err(|_| TaskOutcomeError::Failed("provider resolution panicked".into()))?
    .map_err(TaskOutcomeError::Failed)?;

    let root = if task.project.trim().is_empty() {
        None
    } else {
        let raw = task.project.clone();
        let canonical = tokio::task::spawn_blocking(move || paths::canonical_root(&raw))
            .await
            .map_err(|_| TaskOutcomeError::Failed("project validation panicked".into()))?
            .map_err(TaskOutcomeError::Failed)?;
        Some(canonical)
    };

    let mut system = BACKGROUND_SYSTEM_PROMPT.to_string();
    if !instructions.trim().is_empty() {
        system.push_str("\n\n");
        system.push_str(instructions.trim());
    }

    let run_id = format!("bg-{}", task.id);
    let executor = TurnTools {
        run_id: run_id.clone(),
        root,
        allow_write: false,
        broker_tools: Vec::new(),
        projects: state.projects.clone(),
        db: state.db.clone(),
        broker: None,
    };
    let request = TurnRequest {
        run_id,
        providers: chain,
        messages: vec![
            AgentMessage::text(Role::System, system),
            AgentMessage::text(Role::User, task.prompt.clone()),
        ],
        tools: executor.specs(),
    };

    match tokio::time::timeout(
        TASK_EXECUTION_TIMEOUT,
        run_turn(
            &state.http,
            request,
            &executor,
            |_| std::future::ready(Ok(())),
            cancel.clone(),
        ),
    )
    .await
    {
        Ok(Ok(text)) => Ok(text),
        Ok(Err(_)) if cancel.is_cancelled() => Err(TaskOutcomeError::Cancelled),
        Ok(Err(msg)) => Err(TaskOutcomeError::Failed(msg)),
        Err(_) => {
            cancel.cancel();
            Err(TaskOutcomeError::Timeout)
        }
    }
}

fn truncate_utf8(mut text: String, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text.push_str("\n...[truncated]");
    text
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::AtomicUsize;
    use std::sync::{Arc, Mutex};

    use axum::Router;
    use axum::http::header;
    use axum::routing::post;
    use tokio::net::TcpListener;
    use tokio::sync::{Notify, broadcast};

    use super::*;
    use crate::db::CoreDb;
    use crate::serve::turn::ProjectCache;

    fn test_state(dir: &std::path::Path, db: CoreDb, shutdown: CancellationToken) -> ServerState {
        let (events_tx, _) = broadcast::channel(32);
        ServerState {
            port: 0,
            data_dir: dir.to_path_buf(),
            token: Arc::new("0".repeat(64)),
            projects: Arc::new(Mutex::new(ProjectCache::default())),
            db: Arc::new(Mutex::new(db)),
            events_tx,
            http: kipivo_agent::provider::http_client().unwrap(),
            scheduler_wake: Arc::new(Notify::new()),
            desktop_owners: Arc::new(Mutex::new(HashMap::new())),
            active_foreground_turns: Arc::new(AtomicUsize::new(0)),
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
            shutdown,
        }
    }

    #[tokio::test]
    async fn scheduler_executes_triggered_routine_end_to_end() {
        let app = Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                (
                    [(header::CONTENT_TYPE, "text/event-stream")],
                    "data: {\"choices\":[{\"delta\":{\"content\":\"Routine summary OK.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
                )
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock_server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dir = tempfile::tempdir().unwrap();
        providers::add_provider(
            dir.path(),
            "Local mock".into(),
            "gpt-mock".into(),
            format!("http://{addr}/v1"),
            "openai-completions".into(),
            "test-key".into(),
            128_000,
        )
        .unwrap();

        let db = CoreDb::open(dir.path()).unwrap();
        let routine = db
            .create_routine(
                "Daily check".into(),
                "Summarize status".into(),
                String::new(),
                "daily 09:00".into(),
                "UTC".into(),
                "coalesce".into(),
            )
            .unwrap();
        let created = db.trigger_routine_now(&routine.id).unwrap();

        let shutdown = CancellationToken::new();
        let state = test_state(dir.path(), db, shutdown.clone());
        let handle = tokio::spawn(run(state.clone(), shutdown.clone()));

        let mut completed = None;
        for _ in 0..50 {
            let runs = state
                .db
                .lock()
                .unwrap()
                .list_routine_runs(&routine.id, 12)
                .unwrap();
            if let Some(t) = runs.into_iter().find(|t| t.id == created.task.id)
                && t.status == TaskStatus::Completed
            {
                completed = Some(t);
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        shutdown.cancel();
        let _ = handle.await;
        mock_server.abort();

        let task = completed.expect("scheduled task did not complete");
        assert_eq!(task.result.as_deref(), Some("Routine summary OK."));
        assert!(task.started_at > 0 && task.finished_at >= task.started_at);
    }

    #[tokio::test]
    async fn desktop_owner_disconnect_cancels_in_flight_non_persistent_task() {
        let app = Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                tokio::time::sleep(Duration::from_secs(10)).await;
                (
                    [(header::CONTENT_TYPE, "text/event-stream")],
                    "data: [DONE]\n\n",
                )
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock_server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dir = tempfile::tempdir().unwrap();
        providers::add_provider(
            dir.path(),
            "Slow mock".into(),
            "gpt-slow".into(),
            format!("http://{addr}/v1"),
            "openai-completions".into(),
            "test-key".into(),
            128_000,
        )
        .unwrap();

        let db = CoreDb::open(dir.path()).unwrap();
        let routine = db
            .create_routine_with_options(
                "Window only".into(),
                "Slow check".into(),
                String::new(),
                "acct-a".into(),
                "every 10m".into(),
                "UTC".into(),
                "coalesce".into(),
                String::new(),
                false,
            )
            .unwrap();
        let created = db.trigger_routine_now(&routine.id).unwrap();

        let shutdown = CancellationToken::new();
        let state = test_state(dir.path(), db, shutdown.clone());
        state.register_desktop_owner("acct-a");
        let handle = tokio::spawn(run(state.clone(), shutdown.clone()));

        // Wait until the task is actively running.
        for _ in 0..40 {
            if state
                .active_tasks
                .lock()
                .unwrap()
                .contains_key(&created.task.id)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            state
                .active_tasks
                .lock()
                .unwrap()
                .contains_key(&created.task.id)
        );

        // Disconnecting a different owner must NOT cancel acct-a's task.
        state.register_desktop_owner("acct-b");
        state.unregister_desktop_owner("acct-b");
        assert!(
            state
                .active_tasks
                .lock()
                .unwrap()
                .contains_key(&created.task.id)
        );

        // Disconnecting acct-a's last desktop window cancels the task promptly.
        state.unregister_desktop_owner("acct-a");
        let mut cancelled = None;
        for _ in 0..40 {
            let runs = state
                .db
                .lock()
                .unwrap()
                .list_routine_runs(&routine.id, 12)
                .unwrap();
            if let Some(t) = runs.into_iter().find(|t| t.id == created.task.id)
                && t.status == TaskStatus::Cancelled
            {
                cancelled = Some(t);
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        shutdown.cancel();
        let _ = handle.await;
        mock_server.abort();

        let task = cancelled.expect("task was not cancelled on owner disconnect");
        assert_eq!(task.failure_kind.as_deref(), Some("client_disconnected"));
    }
}
