//! Durable recurring routines and deadline dispatch in SQLite WAL.

use std::collections::HashSet;

use rusqlite::{OptionalExtension, Row, TransactionBehavior, params};

use super::tasks::{ROUTINE_HISTORY_LIMIT, prune_routine_runs_tx};
use super::{CoreDb, RoutineRecord, TaskCreation, next_counter, now_unix_ms};
use crate::schedule::ScheduleRule;
use crate::tasks::{TaskRecord, TaskStatus};

const MISSED_SKIP_GRACE_MS: i64 = 60_000;

fn routine_from_row(row: &Row<'_>) -> rusqlite::Result<RoutineRecord> {
    Ok(RoutineRecord {
        id: row.get(0)?,
        title: row.get(1)?,
        prompt: row.get(2)?,
        project: row.get(3)?,
        owner: row.get(4)?,
        schedule: row.get(5)?,
        timezone: row.get(6)?,
        missed_run_policy: row.get(7)?,
        provider: row.get(8)?,
        run_after_quit: row.get::<_, i64>(9)? != 0,
        enabled: row.get::<_, i64>(10)? != 0,
        next_run_at: row.get::<_, i64>(11)?.max(0) as u64,
        last_run_at: row.get::<_, i64>(12)?.max(0) as u64,
        created_at: row.get::<_, i64>(13)?.max(0) as u64,
    })
}

const ROUTINE_SELECT: &str = "SELECT id, title, prompt, project, owner, schedule, timezone, missed_run_policy, provider, run_after_quit, enabled, next_run_at, last_run_at, created_at FROM routines";

impl CoreDb {
    pub fn list_routines(&self) -> Result<Vec<RoutineRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(&format!("{ROUTINE_SELECT} ORDER BY created_at ASC, id ASC"))
            .map_err(|e| format!("db prepare routines: {e}"))?;
        let rows = stmt
            .query_map([], routine_from_row)
            .map_err(|e| format!("db query routines: {e}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("db row routine: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_routine(&self, id: &str) -> Result<Option<RoutineRecord>, String> {
        self.conn
            .query_row(
                &format!("{ROUTINE_SELECT} WHERE id = ?1"),
                [id],
                routine_from_row,
            )
            .optional()
            .map_err(|e| format!("db get routine: {e}"))
    }

    pub fn create_routine(
        &self,
        title: String,
        prompt: String,
        project: String,
        schedule: String,
        timezone: String,
        missed_run_policy: String,
    ) -> Result<RoutineRecord, String> {
        self.create_routine_with_options(
            title,
            prompt,
            project,
            String::new(),
            schedule,
            timezone,
            missed_run_policy,
            String::new(),
            true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_routine_with_options(
        &self,
        title: String,
        prompt: String,
        project: String,
        owner: String,
        schedule: String,
        timezone: String,
        missed_run_policy: String,
        provider: String,
        run_after_quit: bool,
    ) -> Result<RoutineRecord, String> {
        let title = title.trim().to_string();
        let prompt = prompt.trim().to_string();
        let schedule = schedule.trim().to_string();
        if title.is_empty() || prompt.is_empty() || schedule.is_empty() {
            return Err("title, prompt, and schedule are required".into());
        }
        let policy = if missed_run_policy.trim().is_empty() {
            "coalesce".to_string()
        } else {
            missed_run_policy.trim().to_string()
        };
        if !matches!(policy.as_str(), "coalesce" | "skip") {
            return Err("invalid missedRunPolicy".into());
        }
        let tz = if timezone.trim().is_empty() {
            "UTC".to_string()
        } else {
            timezone.trim().to_string()
        };
        let rule = ScheduleRule::parse(&schedule, &tz, &policy)?;
        let now = now_unix_ms();
        let next_run_at = rule.next_after(now as i64, 0)? as u64;

        self.transaction(TransactionBehavior::Immediate, |tx| {
            let seq = next_counter(tx, "routines_seq")?;
            let record = RoutineRecord {
                id: format!("routine-{seq}"),
                title,
                prompt,
                project,
                owner: owner.trim().to_string(),
                schedule,
                timezone: rule.zone.clone(),
                missed_run_policy: policy,
                provider: provider.trim().to_string(),
                run_after_quit,
                enabled: true,
                next_run_at,
                last_run_at: 0,
                created_at: now,
            };
            tx.execute(
                "INSERT INTO routines(id, title, prompt, project, owner, schedule, timezone, missed_run_policy, provider, run_after_quit, enabled, next_run_at, last_run_at, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11, 0, ?12)",
                params![
                    record.id,
                    record.title,
                    record.prompt,
                    record.project,
                    record.owner,
                    record.schedule,
                    record.timezone,
                    record.missed_run_policy,
                    record.provider,
                    i64::from(record.run_after_quit),
                    record.next_run_at as i64,
                    record.created_at as i64,
                ],
            )
            .map_err(|e| format!("db insert routine: {e}"))?;
            Ok(record)
        })
    }

    pub fn set_routine_enabled(
        &self,
        id: &str,
        enabled: bool,
    ) -> Result<Option<RoutineRecord>, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let Some(mut record) = tx
                .query_row(
                    &format!("{ROUTINE_SELECT} WHERE id = ?1"),
                    [id],
                    routine_from_row,
                )
                .optional()
                .map_err(|e| format!("db get routine: {e}"))?
            else {
                return Ok(None);
            };
            let next_run_at = if enabled {
                let rule = ScheduleRule::parse(
                    &record.schedule,
                    &record.timezone,
                    &record.missed_run_policy,
                )?;
                rule.next_after(now_unix_ms() as i64, 0)? as u64
            } else {
                0
            };
            record.enabled = enabled;
            record.next_run_at = next_run_at;
            tx.execute(
                "UPDATE routines SET enabled = ?2, next_run_at = ?3 WHERE id = ?1",
                params![id, i64::from(enabled), next_run_at as i64],
            )
            .map_err(|e| format!("db update routine: {e}"))?;
            Ok(Some(record))
        })
    }

    /// Manually queues an immediate high-priority (`priority = 1`) run for a routine.
    pub fn trigger_routine_now(&self, id: &str) -> Result<TaskCreation, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let routine = tx
                .query_row(
                    &format!("{ROUTINE_SELECT} WHERE id = ?1"),
                    [id],
                    routine_from_row,
                )
                .optional()
                .map_err(|e| format!("db get routine: {e}"))?
                .ok_or_else(|| "routine not found".to_string())?;
            let now = now_unix_ms();
            let seq = next_counter(tx, "tasks_seq")?;
            let revision = next_counter(tx, "tasks_rev")?;
            let task = TaskRecord {
                id: format!("task-{seq}"),
                title: routine.title,
                prompt: routine.prompt,
                project: routine.project,
                status: TaskStatus::Queued,
                revision,
                created_at: now,
                updated_at: now,
                schedule: Some(routine.schedule),
                routine_id: Some(routine.id.clone()),
                owner: routine.owner,
                provider: routine.provider,
                priority: 1,
                run_after_quit: routine.run_after_quit,
                scheduled_for: 0,
                started_at: 0,
                finished_at: 0,
                missed_count: 0,
                failure_kind: None,
                result: None,
                error: None,
            };
            tx.execute(
                "INSERT INTO tasks(id, title, prompt, project, status, revision, created_at, updated_at, schedule, routine_id, owner, provider, priority, run_after_quit, scheduled_for)
                 VALUES (?1, ?2, ?3, ?4, 'queued', ?5, ?6, ?6, ?7, ?8, ?9, ?10, 1, ?11, 0)",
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
                    i64::from(task.run_after_quit),
                ],
            )
            .map_err(|e| format!("db insert routine run: {e}"))?;
            tx.execute(
                "UPDATE routines SET last_run_at = ?2 WHERE id = ?1",
                params![routine.id, now as i64],
            )
            .map_err(|e| format!("db update routine last_run_at: {e}"))?;
            Ok(TaskCreation {
                task,
                revision,
                created: true,
            })
        })
    }

    pub fn delete_routine(&self, id: &str) -> Result<bool, String> {
        let n = self
            .conn
            .execute("DELETE FROM routines WHERE id = ?1", [id])
            .map_err(|e| format!("db delete routine: {e}"))?;
        Ok(n > 0)
    }

    /// Evaluates enabled routines whose `next_run_at <= now_ms`, enqueuing due
    /// tasks while honoring per-owner desktop presence (`run_after_quit`),
    /// overlap prevention, adaptive catch-up expiration, and `coalesce` vs `skip`.
    pub fn dispatch_due_routines(
        &self,
        now_ms: i64,
        online_desktop_owners: &HashSet<String>,
    ) -> Result<Vec<TaskCreation>, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let mut stmt = tx
                .prepare(&format!(
                    "{ROUTINE_SELECT} WHERE enabled = 1 AND next_run_at > 0 AND next_run_at <= ?1 ORDER BY next_run_at ASC, id ASC"
                ))
                .map_err(|e| format!("db prepare due routines: {e}"))?;
            let due: Vec<RoutineRecord> = stmt
                .query_map([now_ms], routine_from_row)
                .and_then(Iterator::collect)
                .map_err(|e| format!("db query due routines: {e}"))?;
            drop(stmt);

            let mut spawned = Vec::new();
            for routine in due {
                if !routine.run_after_quit && !online_desktop_owners.contains(&routine.owner) {
                    continue;
                }
                let Ok(rule) = ScheduleRule::parse(
                    &routine.schedule,
                    &routine.timezone,
                    &routine.missed_run_policy,
                ) else {
                    let _ = tx.execute(
                        "UPDATE routines SET enabled = 0, next_run_at = 0 WHERE id = ?1",
                        [&routine.id],
                    );
                    continue;
                };
                let (missed_count, next_deadline) =
                    match rule.count_missed_slots(routine.next_run_at as i64, now_ms) {
                        Ok(pair) => pair,
                        Err(_) => {
                            let _ = tx.execute(
                                "UPDATE routines SET enabled = 0, next_run_at = 0 WHERE id = ?1",
                                [&routine.id],
                            );
                            continue;
                        }
                    };
                let has_active_run: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM tasks WHERE routine_id = ?1 AND status IN ('queued', 'running'))",
                        [&routine.id],
                        |row| row.get::<_, i64>(0),
                    )
                    .map(|v| v != 0)
                    .map_err(|e| format!("db check active routine run: {e}"))?;

                if has_active_run {
                    tx.execute(
                        "UPDATE routines SET next_run_at = ?2 WHERE id = ?1",
                        params![routine.id, next_deadline],
                    )
                    .map_err(|e| format!("db advance overlapping routine: {e}"))?;
                    continue;
                }

                let late_ms = now_ms.saturating_sub(routine.next_run_at as i64);
                let skip_reason = if rule.skip_missed && late_ms >= MISSED_SKIP_GRACE_MS {
                    Some("missed_skip")
                } else if !rule.skip_missed && late_ms > rule.catch_up_window_ms() {
                    Some("expired_catch_up")
                } else {
                    None
                };

                let seq = next_counter(tx, "tasks_seq")?;
                let revision = next_counter(tx, "tasks_rev")?;
                let now = now_ms.max(0) as u64;

                if let Some(reason) = skip_reason {
                    let task = TaskRecord {
                        id: format!("task-{seq}"),
                        title: routine.title,
                        prompt: routine.prompt,
                        project: routine.project,
                        status: TaskStatus::Skipped,
                        revision,
                        created_at: now,
                        updated_at: now,
                        schedule: Some(routine.schedule),
                        routine_id: Some(routine.id.clone()),
                        owner: routine.owner,
                        provider: routine.provider,
                        priority: 0,
                        run_after_quit: routine.run_after_quit,
                        scheduled_for: routine.next_run_at,
                        started_at: 0,
                        finished_at: now,
                        missed_count,
                        failure_kind: Some(reason.to_string()),
                        result: None,
                        error: None,
                    };
                    tx.execute(
                        "INSERT INTO tasks(id, title, prompt, project, status, revision, created_at, updated_at, schedule, routine_id, owner, provider, priority, run_after_quit, scheduled_for, finished_at, missed_count, failure_kind)
                         VALUES (?1, ?2, ?3, ?4, 'skipped', ?5, ?6, ?6, ?7, ?8, ?9, ?10, 0, ?11, ?12, ?6, ?13, ?14)",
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
                            i64::from(task.run_after_quit),
                            task.scheduled_for as i64,
                            missed_count as i64,
                            reason,
                        ],
                    )
                    .map_err(|e| format!("db insert skipped routine task: {e}"))?;
                    tx.execute(
                        "UPDATE routines SET next_run_at = ?2 WHERE id = ?1",
                        params![routine.id, next_deadline],
                    )
                    .map_err(|e| format!("db advance skipped routine: {e}"))?;
                    let _ = prune_routine_runs_tx(tx, &routine.id, ROUTINE_HISTORY_LIMIT)?;
                    spawned.push(TaskCreation {
                        task,
                        revision,
                        created: true,
                    });
                    continue;
                }

                let task = TaskRecord {
                    id: format!("task-{seq}"),
                    title: routine.title,
                    prompt: routine.prompt,
                    project: routine.project,
                    status: TaskStatus::Queued,
                    revision,
                    created_at: now,
                    updated_at: now,
                    schedule: Some(routine.schedule),
                    routine_id: Some(routine.id.clone()),
                    owner: routine.owner,
                    provider: routine.provider,
                    priority: 0,
                    run_after_quit: routine.run_after_quit,
                    scheduled_for: 0,
                    started_at: 0,
                    finished_at: 0,
                    missed_count: missed_count.saturating_sub(1),
                    failure_kind: None,
                    result: None,
                    error: None,
                };
                tx.execute(
                    "INSERT INTO tasks(id, title, prompt, project, status, revision, created_at, updated_at, schedule, routine_id, owner, provider, priority, run_after_quit, scheduled_for, missed_count)
                     VALUES (?1, ?2, ?3, ?4, 'queued', ?5, ?6, ?6, ?7, ?8, ?9, ?10, 0, ?11, 0, ?12)",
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
                        i64::from(task.run_after_quit),
                        task.missed_count as i64,
                    ],
                )
                .map_err(|e| format!("db enqueue routine task: {e}"))?;
                tx.execute(
                    "UPDATE routines SET next_run_at = ?2, last_run_at = ?3 WHERE id = ?1",
                    params![routine.id, next_deadline, now as i64],
                )
                .map_err(|e| format!("db update dispatched routine: {e}"))?;
                spawned.push(TaskCreation {
                    task,
                    revision,
                    created: true,
                });
            }
            Ok(spawned)
        })
    }

    /// Returns the earliest Unix-ms timestamp when either a queued task or an
    /// eligible enabled routine becomes due. `Some(0)` means work is due now.
    pub fn next_scheduler_deadline(
        &self,
        online_desktop_owners: &HashSet<String>,
    ) -> Result<Option<i64>, String> {
        let task_due: Option<i64> = self
            .conn
            .query_row(
                "SELECT MIN(scheduled_for) FROM tasks WHERE status = 'queued' AND (routine_id IS NOT NULL OR scheduled_for > 0)",
                [],
                |row| row.get(0),
            )
            .map_err(|e| format!("db next task deadline: {e}"))?;
        let mut stmt = self
            .conn
            .prepare(
                "SELECT owner, run_after_quit, next_run_at FROM routines WHERE enabled = 1 AND next_run_at > 0",
            )
            .map_err(|e| format!("db prepare routine deadline: {e}"))?;
        let routine_due = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? != 0,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(|e| format!("db query routine deadline: {e}"))?
            .filter_map(Result::ok)
            .filter(|(owner, run_after_quit, _)| {
                *run_after_quit || online_desktop_owners.contains(owner)
            })
            .map(|(_, _, next_run_at)| next_run_at)
            .min();
        Ok(match (task_due, routine_due) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        })
    }
}
