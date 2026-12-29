//! Task mutations serialize receipt lookup, revision checks and writes across
//! all processes that share a profile. Broadcasts happen only after commit.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params};
use serde::Serialize;

use super::{CoreDb, current_counter, next_counter, now_unix_ms};
use crate::tasks::{TaskRecord, TaskSnapshot, TaskStatus};

pub const ROUTINE_HISTORY_LIMIT: usize = 12;

#[derive(Debug, Serialize)]
pub struct TaskCreation {
    pub task: TaskRecord,
    pub revision: u64,
    #[serde(skip)]
    pub created: bool,
}

pub(super) const TASK_SELECT: &str = "SELECT id, title, prompt, project, status, revision, created_at, updated_at, schedule, routine_id, owner, provider, priority, run_after_quit, scheduled_for, started_at, finished_at, missed_count, failure_kind, result, error FROM tasks";

pub(super) fn task_from_row(row: &Row<'_>) -> rusqlite::Result<TaskRecord> {
    let status = match row.get::<_, String>(4)?.as_str() {
        "queued" => TaskStatus::Queued,
        "running" => TaskStatus::Running,
        "completed" => TaskStatus::Completed,
        "failed" => TaskStatus::Failed,
        "cancelled" => TaskStatus::Cancelled,
        "skipped" => TaskStatus::Skipped,
        _ => {
            return Err(rusqlite::Error::FromSqlConversionFailure(
                4,
                rusqlite::types::Type::Text,
                "unknown task status".into(),
            ));
        }
    };
    Ok(TaskRecord {
        id: row.get(0)?,
        title: row.get(1)?,
        prompt: row.get(2)?,
        project: row.get(3)?,
        status,
        revision: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        schedule: row.get(8)?,
        routine_id: row.get(9)?,
        owner: row.get(10)?,
        provider: row.get(11)?,
        priority: row.get(12)?,
        run_after_quit: row.get::<_, i64>(13)? != 0,
        scheduled_for: row.get::<_, i64>(14)?.max(0) as u64,
        started_at: row.get::<_, i64>(15)?.max(0) as u64,
        finished_at: row.get::<_, i64>(16)?.max(0) as u64,
        missed_count: row.get::<_, i64>(17)?.max(0) as u32,
        failure_kind: row.get(18)?,
        result: row.get(19)?,
        error: row.get(20)?,
    })
}

fn get_task(conn: &Connection, id: &str) -> Result<Option<TaskRecord>, String> {
    conn.query_row(&format!("{TASK_SELECT} WHERE id = ?1"), [id], task_from_row)
        .optional()
        .map_err(|e| format!("db get task: {e}"))
}

pub(super) fn prune_routine_runs_tx(
    tx: &Transaction<'_>,
    routine_id: &str,
    keep: usize,
) -> Result<usize, String> {
    let deleted = tx
        .execute(
            "DELETE FROM tasks
             WHERE routine_id = ?1
               AND status IN ('completed', 'failed', 'cancelled', 'skipped')
               AND id NOT IN (
                   SELECT id FROM tasks
                   WHERE routine_id = ?1
                     AND status IN ('completed', 'failed', 'cancelled', 'skipped')
                   ORDER BY created_at DESC, id DESC
                   LIMIT ?2
               )",
            params![routine_id, keep as i64],
        )
        .map_err(|e| format!("db prune routine runs: {e}"))?;
    if deleted > 0 {
        tx.execute(
            "DELETE FROM task_receipts WHERE task_id NOT IN (SELECT id FROM tasks)",
            [],
        )
        .map_err(|e| format!("db clear pruned receipts: {e}"))?;
    }
    Ok(deleted)
}

impl CoreDb {
    pub fn list_tasks(&self) -> Result<TaskSnapshot, String> {
        self.transaction(TransactionBehavior::Deferred, |tx| {
            let revision = current_counter(tx, "tasks_rev")?;
            let mut stmt = tx
                .prepare(&format!("{TASK_SELECT} ORDER BY created_at ASC, id ASC"))
                .map_err(|e| format!("db prepare tasks: {e}"))?;
            let tasks = stmt
                .query_map([], task_from_row)
                .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
                .map_err(|e| format!("db list tasks: {e}"))?;
            Ok(TaskSnapshot { revision, tasks })
        })
    }

    pub fn list_routine_runs(
        &self,
        routine_id: &str,
        limit: usize,
    ) -> Result<Vec<TaskRecord>, String> {
        let cap = limit.clamp(1, 50) as i64;
        self.transaction(TransactionBehavior::Deferred, |tx| {
            let mut stmt = tx
                .prepare(&format!(
                    "{TASK_SELECT} WHERE routine_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2"
                ))
                .map_err(|e| format!("db prepare routine runs: {e}"))?;
            let runs = stmt
                .query_map(params![routine_id, cap], task_from_row)
                .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
                .map_err(|e| format!("db list routine runs: {e}"))?;
            Ok(runs)
        })
    }

    pub fn create_task(
        &self,
        title: String,
        prompt: String,
        project: String,
        schedule: Option<String>,
        request_id: Option<String>,
    ) -> Result<TaskCreation, String> {
        self.create_task_with_options(
            title,
            prompt,
            project,
            schedule,
            request_id,
            String::new(),
            String::new(),
            0,
            true,
            0,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_task_with_options(
        &self,
        title: String,
        prompt: String,
        project: String,
        schedule: Option<String>,
        request_id: Option<String>,
        owner: String,
        provider: String,
        priority: i32,
        run_after_quit: bool,
        scheduled_for: u64,
        routine_id: Option<String>,
    ) -> Result<TaskCreation, String> {
        let title = title.trim().to_string();
        let prompt = prompt.trim().to_string();
        if title.is_empty() || prompt.is_empty() {
            return Err("title and prompt are required".into());
        }
        let request_id = request_id.filter(|id| !id.is_empty());
        let owner = owner.trim().to_string();
        let provider = provider.trim().to_string();
        self.transaction(TransactionBehavior::Immediate, |tx| {
            if let Some(ref rid) = request_id
                && let Some(existing_id) = tx
                    .query_row(
                        "SELECT task_id FROM task_receipts WHERE request_id = ?1",
                        [rid],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|e| format!("db receipt lookup: {e}"))?
                && let Some(task) = get_task(tx, &existing_id)?
            {
                if task.title != title
                    || task.prompt != prompt
                    || task.project != project
                    || task.schedule != schedule
                {
                    return Err("conflict: request_id already used for another task".into());
                }
                return Ok(TaskCreation {
                    task,
                    revision: current_counter(tx, "tasks_rev")?,
                    created: false,
                });
            }
            let seq = next_counter(tx, "tasks_seq")?;
            let revision = next_counter(tx, "tasks_rev")?;
            let now = now_unix_ms();
            let task = TaskRecord {
                id: format!("task-{seq}"),
                title,
                prompt,
                project,
                schedule,
                routine_id,
                owner,
                provider,
                priority,
                run_after_quit,
                scheduled_for,
                started_at: 0,
                finished_at: 0,
                missed_count: 0,
                failure_kind: None,
                revision,
                status: TaskStatus::Queued,
                created_at: now,
                updated_at: now,
                result: None,
                error: None,
            };
            tx.execute(
                "INSERT INTO tasks(id, title, prompt, project, status, revision, created_at, updated_at, schedule, routine_id, owner, provider, priority, run_after_quit, scheduled_for)
                 VALUES (?1, ?2, ?3, ?4, 'queued', ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    task.id,
                    task.title,
                    task.prompt,
                    task.project,
                    revision,
                    now,
                    task.schedule,
                    task.routine_id,
                    task.owner,
                    task.provider,
                    task.priority,
                    i64::from(task.run_after_quit),
                    task.scheduled_for as i64,
                ],
            )
            .map_err(|e| format!("db insert task: {e}"))?;
            if let Some(rid) = request_id {
                tx.execute(
                    "INSERT INTO task_receipts(request_id, task_id) VALUES (?1, ?2)",
                    params![rid, task.id],
                )
                .map_err(|e| format!("db insert receipt: {e}"))?;
            }
            Ok(TaskCreation {
                task,
                revision,
                created: true,
            })
        })
    }

    pub fn transition_task(
        &self,
        id: &str,
        status: TaskStatus,
        expected_revision: Option<u64>,
        result: Option<String>,
        error: Option<String>,
    ) -> Result<(TaskRecord, u64), String> {
        let failure_kind = match status {
            TaskStatus::Cancelled => Some("cancelled".to_string()),
            TaskStatus::Failed => Some("provider_error".to_string()),
            _ => None,
        };
        self.transition_task_with_kind(id, status, expected_revision, result, error, failure_kind)
    }

    pub fn transition_task_with_kind(
        &self,
        id: &str,
        status: TaskStatus,
        expected_revision: Option<u64>,
        result: Option<String>,
        error: Option<String>,
        failure_kind: Option<String>,
    ) -> Result<(TaskRecord, u64), String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let mut task = get_task(tx, id)?.ok_or("task not found")?;
            if expected_revision.is_some_and(|expected| task.revision != expected) {
                return Err("conflict: stale task revision".into());
            }
            let revision = next_counter(tx, "tasks_rev")?;
            let now = now_unix_ms();
            task.status = status;
            task.revision = revision;
            task.updated_at = now;
            if matches!(
                status,
                TaskStatus::Completed
                    | TaskStatus::Failed
                    | TaskStatus::Cancelled
                    | TaskStatus::Skipped
            ) {
                task.finished_at = now;
            }
            task.failure_kind = failure_kind.or(task.failure_kind);
            task.result = result.or(task.result);
            task.error = error.or(task.error);
            tx.execute(
                "UPDATE tasks SET status = ?2, revision = ?3, updated_at = ?4, finished_at = ?5, failure_kind = ?6, result = ?7, error = ?8 WHERE id = ?1",
                params![
                    id,
                    status.as_str(),
                    revision,
                    now,
                    task.finished_at as i64,
                    task.failure_kind,
                    task.result,
                    task.error,
                ],
            )
            .map_err(|e| format!("db update task: {e}"))?;
            if let Some(ref rid) = task.routine_id
                && matches!(
                    status,
                    TaskStatus::Completed
                        | TaskStatus::Failed
                        | TaskStatus::Cancelled
                        | TaskStatus::Skipped
                )
            {
                let _ = prune_routine_runs_tx(tx, rid, ROUTINE_HISTORY_LIMIT)?;
            }
            Ok((task, revision))
        })
    }

    pub fn cancel_routine_queued_tasks(&self, routine_id: &str) -> Result<usize, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let now = now_unix_ms();
            let count = tx
                .execute(
                    "UPDATE tasks SET status = 'cancelled', updated_at = ?2, finished_at = ?2, failure_kind = 'routine_stopped' WHERE routine_id = ?1 AND status = 'queued'",
                    params![routine_id, now as i64],
                )
                .map_err(|e| format!("db cancel queued routine tasks: {e}"))?;
            if count > 0 {
                let _ = next_counter(tx, "tasks_rev")?;
                let _ = prune_routine_runs_tx(tx, routine_id, ROUTINE_HISTORY_LIMIT)?;
            }
            Ok(count)
        })
    }

    /// Atomically claims the highest-priority oldest due scheduled or routine task,
    /// skipping any routine already present in `active_routine_ids`.
    pub fn claim_next_due_task(
        &self,
        now_ms: i64,
        min_priority: i32,
        active_routine_ids: &HashSet<String>,
    ) -> Result<Option<(TaskRecord, u64)>, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let mut stmt = tx
                .prepare(&format!(
                    "{TASK_SELECT} WHERE status = 'queued' AND priority >= ?2 AND (routine_id IS NOT NULL OR (scheduled_for > 0 AND scheduled_for <= ?1)) AND scheduled_for <= ?1 ORDER BY priority DESC, scheduled_for ASC, created_at ASC, id ASC"
                ))
                .map_err(|e| format!("db prepare claim due task: {e}"))?;
            let candidates: Vec<TaskRecord> = stmt
                .query_map(params![now_ms, min_priority], task_from_row)
                .and_then(Iterator::collect)
                .map_err(|e| format!("db query due tasks: {e}"))?;
            drop(stmt);

            let Some(mut task) = candidates.into_iter().find(|t| {
                t.routine_id
                    .as_ref()
                    .is_none_or(|rid| !active_routine_ids.contains(rid))
            }) else {
                return Ok(None);
            };
            let revision = next_counter(tx, "tasks_rev")?;
            let now = now_ms.max(0) as u64;
            task.status = TaskStatus::Running;
            task.revision = revision;
            task.updated_at = now;
            task.started_at = now;
            tx.execute(
                "UPDATE tasks SET status = 'running', revision = ?2, updated_at = ?3, started_at = ?3 WHERE id = ?1",
                params![task.id, revision, now],
            )
            .map_err(|e| format!("db mark task running: {e}"))?;
            Ok(Some((task, revision)))
        })
    }

    /// Marks stale `running` tasks left behind by a previous process crash as
    /// `failed` so they are never silently replayed against a billed provider.
    pub fn recover_interrupted_tasks(&self) -> Result<usize, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let now = now_unix_ms();
            let count = tx
                .execute(
                    "UPDATE tasks SET status = 'failed', updated_at = ?1, finished_at = ?1, failure_kind = COALESCE(failure_kind, 'interrupted'), error = COALESCE(error, 'interrupted by server restart') WHERE status = 'running'",
                    [now],
                )
                .map_err(|e| format!("db recover interrupted tasks: {e}"))?;
            if count > 0 {
                let _ = next_counter(tx, "tasks_rev")?;
            }
            Ok(count)
        })
    }

    pub fn clear_completed_tasks(&self) -> Result<(usize, u64), String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let deleted = tx
                .execute(
                    "DELETE FROM tasks WHERE status IN ('completed', 'failed', 'cancelled', 'skipped')",
                    [],
                )
                .map_err(|e| format!("db clear tasks: {e}"))?;
            tx.execute(
                "DELETE FROM task_receipts WHERE task_id NOT IN (SELECT id FROM tasks)",
                [],
            )
            .map_err(|e| format!("db clear receipts: {e}"))?;
            let revision = if deleted > 0 {
                next_counter(tx, "tasks_rev")?
            } else {
                current_counter(tx, "tasks_rev")?
            };
            Ok((deleted, revision))
        })
    }
}
