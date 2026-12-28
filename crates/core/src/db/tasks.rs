//! Task mutations serialize receipt lookup, revision checks and writes across
//! all processes that share a profile. Broadcasts happen only after commit.

use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::Serialize;

use super::{CoreDb, current_counter, next_counter, now_unix_ms};
use crate::tasks::{TaskRecord, TaskSnapshot, TaskStatus};

#[derive(Debug, Serialize)]
pub struct TaskCreation {
    pub task: TaskRecord,
    pub revision: u64,
    #[serde(skip)]
    pub created: bool,
}

fn task_from_row(row: &Row<'_>) -> rusqlite::Result<TaskRecord> {
    let status = match row.get::<_, String>(4)?.as_str() {
        "queued" => TaskStatus::Queued,
        "running" => TaskStatus::Running,
        "completed" => TaskStatus::Completed,
        "failed" => TaskStatus::Failed,
        "cancelled" => TaskStatus::Cancelled,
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
        result: row.get(9)?,
        error: row.get(10)?,
    })
}

fn get_task(conn: &Connection, id: &str) -> Result<Option<TaskRecord>, String> {
    conn.query_row(
        "SELECT id, title, prompt, project, status, revision, created_at, updated_at, schedule, result, error
         FROM tasks WHERE id = ?1", [id], task_from_row,
    ).optional().map_err(|e| format!("db get task: {e}"))
}

impl CoreDb {
    pub fn list_tasks(&self) -> Result<TaskSnapshot, String> {
        self.transaction(TransactionBehavior::Deferred, |tx| {
            let revision = current_counter(tx, "tasks_rev")?;
            let mut stmt = tx.prepare(
                "SELECT id, title, prompt, project, status, revision, created_at, updated_at, schedule, result, error
                 FROM tasks ORDER BY created_at ASC, id ASC",
            ).map_err(|e| format!("db prepare tasks: {e}"))?;
            let tasks = stmt.query_map([], task_from_row)
                .and_then(Iterator::collect::<rusqlite::Result<Vec<_>>>)
                .map_err(|e| format!("db list tasks: {e}"))?;
            Ok(TaskSnapshot { revision, tasks })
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
        let title = title.trim().to_string();
        let prompt = prompt.trim().to_string();
        if title.is_empty() || prompt.is_empty() {
            return Err("title and prompt are required".into());
        }
        let request_id = request_id.filter(|id| !id.is_empty());
        self.transaction(TransactionBehavior::Immediate, |tx| {
            if let Some(ref rid) = request_id
                && let Some(existing_id) = tx.query_row(
                    "SELECT task_id FROM task_receipts WHERE request_id = ?1", [rid],
                    |row| row.get::<_, String>(0),
                ).optional().map_err(|e| format!("db receipt lookup: {e}"))?
                && let Some(task) = get_task(tx, &existing_id)?
            {
                if task.title != title || task.prompt != prompt || task.project != project || task.schedule != schedule {
                    return Err("conflict: request_id already used for another task".into());
                }
                return Ok(TaskCreation { task, revision: current_counter(tx, "tasks_rev")?, created: false });
            }
            let seq = next_counter(tx, "tasks_seq")?;
            let revision = next_counter(tx, "tasks_rev")?;
            let now = now_unix_ms();
            let task = TaskRecord {
                id: format!("task-{seq}"),
                title, prompt, project, schedule, revision,
                status: TaskStatus::Queued,
                created_at: now,
                updated_at: now,
                result: None,
                error: None,
            };
            tx.execute(
                "INSERT INTO tasks(id, title, prompt, project, status, revision, created_at, updated_at, schedule)
                 VALUES (?1, ?2, ?3, ?4, 'queued', ?5, ?6, ?6, ?7)",
                params![task.id, task.title, task.prompt, task.project, revision, now, task.schedule],
            ).map_err(|e| format!("db insert task: {e}"))?;
            if let Some(rid) = request_id {
                tx.execute(
                    "INSERT OR REPLACE INTO task_receipts(request_id, task_id) VALUES (?1, ?2)",
                    params![rid, task.id],
                ).map_err(|e| format!("db insert receipt: {e}"))?;
            }
            Ok(TaskCreation { task, revision, created: true })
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
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let mut task = get_task(tx, id)?.ok_or("task not found")?;
            if expected_revision.is_some_and(|expected| task.revision != expected) {
                return Err("conflict: stale task revision".into());
            }
            let revision = next_counter(tx, "tasks_rev")?;
            task.status = status;
            task.revision = revision;
            task.updated_at = now_unix_ms();
            task.result = result.or(task.result);
            task.error = error.or(task.error);
            tx.execute(
                "UPDATE tasks SET status = ?2, revision = ?3, updated_at = ?4, result = ?5, error = ?6 WHERE id = ?1",
                params![id, status.as_str(), revision, task.updated_at, task.result, task.error],
            ).map_err(|e| format!("db update task: {e}"))?;
            Ok((task, revision))
        })
    }

    pub fn clear_completed_tasks(&self) -> Result<(usize, u64), String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let removed = tx
                .execute(
                    "DELETE FROM tasks WHERE status IN ('completed', 'failed', 'cancelled')",
                    [],
                )
                .map_err(|e| format!("db clear tasks: {e}"))?;
            tx.execute(
                "DELETE FROM task_receipts WHERE task_id NOT IN (SELECT id FROM tasks)",
                [],
            )
            .map_err(|e| format!("db clear receipts: {e}"))?;
            let revision = if removed > 0 {
                next_counter(tx, "tasks_rev")?
            } else {
                current_counter(tx, "tasks_rev")?
            };
            Ok((removed, revision))
        })
    }
}
