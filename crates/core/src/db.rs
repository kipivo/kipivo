//! Unified SQLite WAL store (`kipivo.sqlite3`) for settings, durable tasks,
//! routines, chat history with FTS5 search, and file undo batches (ADR-0012).

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use crate::storage::{SettingsPatch, UserSettings};
mod tasks;
mod undo;
pub use tasks::TaskCreation;
pub use undo::TrackedWrite;

const DB_FILE: &str = "kipivo.sqlite3";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRecord {
    pub id: String,
    pub title: String,
    pub prompt: String,
    #[serde(default)]
    pub project: String,
    pub schedule: String,
    #[serde(default = "default_utc")]
    pub timezone: String,
    #[serde(default = "default_coalesce")]
    pub missed_run_policy: String,
    pub enabled: bool,
    pub created_at: u64,
}

fn default_utc() -> String {
    "UTC".into()
}

fn default_coalesce() -> String {
    "coalesce".into()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRecord {
    pub id: String,
    pub project: String,
    pub title: String,
    pub updated_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHit {
    pub chat_id: String,
    pub title: String,
    pub excerpt: String,
}

pub struct CoreDb {
    conn: Connection,
}

impl CoreDb {
    pub fn open(data_dir: &Path) -> Result<Self, String> {
        crate::storage::ensure_private_dir(data_dir)?;
        let path = data_dir.join(DB_FILE);
        let conn = Connection::open(&path).map_err(|e| format!("cannot open sqlite db: {e}"))?;
        crate::storage::ensure_private_file_mode(&path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| format!("cannot set busy_timeout: {e}"))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("cannot enable WAL: {e}"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("cannot enable foreign_keys: {e}"))?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                prompt TEXT NOT NULL,
                project TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                revision INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                schedule TEXT,
                result TEXT,
                error TEXT
            );
            CREATE TABLE IF NOT EXISTS task_receipts (
                request_id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS routines (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                prompt TEXT NOT NULL,
                project TEXT NOT NULL DEFAULT '',
                schedule TEXT NOT NULL,
                timezone TEXT NOT NULL DEFAULT 'UTC',
                missed_run_policy TEXT NOT NULL DEFAULT 'coalesce',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS tasks_queued ON tasks(status) WHERE status = 'queued';
            CREATE INDEX IF NOT EXISTS routines_enabled ON routines(enabled) WHERE enabled = 1;
            CREATE TABLE IF NOT EXISTS chats (
                id TEXT PRIMARY KEY,
                project TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chat_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                body TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS chat_messages_fts USING fts5(
                chat_id UNINDEXED,
                body
            );
            CREATE TABLE IF NOT EXISTS undo_batches (
                id TEXT PRIMARY KEY,
                root TEXT NOT NULL,
                entries_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            "#,
        )
        .map_err(|e| format!("cannot initialize sqlite schema: {e}"))?;
        Ok(Self { conn })
    }

    // The WebSocket server and standalone CLI have separate SQLite connections.
    // An in-process mutex alone cannot protect read-modify-write operations.
    fn transaction<T>(
        &self,
        behavior: TransactionBehavior,
        op: impl FnOnce(&Transaction<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        let tx = Transaction::new_unchecked(&self.conn, behavior)
            .map_err(|e| format!("db begin transaction: {e}"))?;
        let result = op(&tx)?;
        tx.commit()
            .map_err(|e| format!("db commit transaction: {e}"))?;
        Ok(result)
    }

    pub(crate) fn scheduler_counts(&self) -> Result<(usize, usize), String> {
        self.conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM tasks WHERE status = 'queued'),
                    (SELECT COUNT(*) FROM routines WHERE enabled = 1)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| format!("db scheduler counts: {e}"))
    }

    // ---- Settings ----

    pub fn load_settings(&self) -> Result<UserSettings, String> {
        let raw: Option<String> = self
            .conn
            .query_row("SELECT value FROM meta WHERE key = 'settings'", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| format!("db read settings: {e}"))?;
        let Some(raw) = raw else {
            return Ok(UserSettings::default());
        };
        let settings: UserSettings =
            serde_json::from_str(&raw).map_err(|_| "corrupted settings record".to_string())?;
        settings.validate()?;
        Ok(settings)
    }

    pub fn save_settings(&self, settings: &UserSettings) -> Result<UserSettings, String> {
        settings.validate()?;
        let encoded = serde_json::to_string(settings).map_err(|_| "cannot encode settings")?;
        self.conn
            .execute(
                "INSERT INTO meta(key, value) VALUES ('settings', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [encoded],
            )
            .map_err(|e| format!("db write settings: {e}"))?;
        Ok(settings.clone())
    }

    pub fn patch_settings(&self, patch: SettingsPatch) -> Result<UserSettings, String> {
        self.transaction(TransactionBehavior::Immediate, |_| {
            let mut settings = self.load_settings()?;
            if let Some(locale) = patch.locale {
                settings.locale = locale;
            }
            if let Some(theme) = patch.theme {
                settings.theme = theme;
            }
            if let Some(source) = patch.default_source {
                settings.default_source = source;
            }
            if let Some(instructions) = patch.custom_instructions {
                settings.custom_instructions = instructions;
            }
            settings.updated_at = now_unix_ms() as i64;
            self.save_settings(&settings)
        })
    }

    // ---- Routines ----

    pub fn list_routines(&self) -> Result<Vec<RoutineRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, title, prompt, project, schedule, timezone, missed_run_policy, enabled, created_at FROM routines ORDER BY created_at ASC",
            )
            .map_err(|e| format!("db prepare routines: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(RoutineRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    prompt: row.get(2)?,
                    project: row.get(3)?,
                    schedule: row.get(4)?,
                    timezone: row.get(5)?,
                    missed_run_policy: row.get(6)?,
                    enabled: row.get::<_, i64>(7)? != 0,
                    created_at: row.get::<_, i64>(8)? as u64,
                })
            })
            .map_err(|e| format!("db query routines: {e}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("db row routine: {e}"))?);
        }
        Ok(out)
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
        let title = title.trim().to_string();
        let prompt = prompt.trim().to_string();
        let schedule = schedule.trim().to_string();
        if title.is_empty() || prompt.is_empty() || schedule.is_empty() {
            return Err("title, prompt, and schedule are required".into());
        }
        if !matches!(missed_run_policy.as_str(), "coalesce" | "skip") {
            return Err("invalid missedRunPolicy".into());
        }
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let seq = next_counter(tx, "routines_seq")?;
            let now = now_unix_ms();
            let record = RoutineRecord {
                id: format!("routine-{seq}"),
                title,
                prompt,
                project,
                schedule,
                timezone: if timezone.is_empty() {
                    "UTC".into()
                } else {
                    timezone
                },
                missed_run_policy,
                enabled: true,
                created_at: now,
            };
            tx.execute(
                    "INSERT INTO routines(id, title, prompt, project, schedule, timezone, missed_run_policy, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        record.id,
                        record.title,
                        record.prompt,
                        record.project,
                        record.schedule,
                        record.timezone,
                        record.missed_run_policy,
                        1i64,
                        record.created_at as i64,
                    ],
                )
                .map_err(|e| format!("db insert routine: {e}"))?;
            Ok(record)
        })
    }

    pub fn delete_routine(&self, id: &str) -> Result<bool, String> {
        let n = self
            .conn
            .execute("DELETE FROM routines WHERE id = ?1", [id])
            .map_err(|e| format!("db delete routine: {e}"))?;
        Ok(n > 0)
    }

    // ---- Chat History & FTS5 Search ----

    pub fn save_chat_message(
        &self,
        chat_id: &str,
        project: &str,
        title: &str,
        role: &str,
        body: &str,
    ) -> Result<ChatRecord, String> {
        if chat_id.is_empty() || body.is_empty() {
            return Err("chat_id and body are required".into());
        }
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let now = now_unix_ms();
            let title = if title.trim().is_empty() {
                "Untitled"
            } else {
                title.trim()
            };
            tx.execute(
                    "INSERT INTO chats(id, project, title, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at",
                    params![chat_id, project, title, now as i64],
                )
                .map_err(|e| format!("db upsert chat: {e}"))?;
            tx.execute(
                    "INSERT INTO chat_messages(chat_id, role, body, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![chat_id, role, body, now as i64],
                )
                .map_err(|e| format!("db insert message: {e}"))?;
            tx.execute(
                    "INSERT INTO chat_messages_fts(chat_id, body) VALUES (?1, ?2)",
                    params![chat_id, body],
                )
                .map_err(|e| format!("db index message: {e}"))?;
            Ok(ChatRecord {
                id: chat_id.to_string(),
                project: project.to_string(),
                title: title.to_string(),
                updated_at: now,
            })
        })
    }

    pub fn list_chats(&self, limit: usize) -> Result<Vec<ChatRecord>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, project, title, updated_at FROM chats ORDER BY updated_at DESC LIMIT ?1")
            .map_err(|e| format!("db prepare chats: {e}"))?;
        let rows = stmt
            .query_map([limit.clamp(1, 200) as i64], |row| {
                Ok(ChatRecord {
                    id: row.get(0)?,
                    project: row.get(1)?,
                    title: row.get(2)?,
                    updated_at: row.get::<_, i64>(3)? as u64,
                })
            })
            .map_err(|e| format!("db query chats: {e}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("db row chat: {e}"))?);
        }
        Ok(out)
    }

    pub fn search_chats(&self, query: &str, limit: usize) -> Result<Vec<ChatHit>, String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let escaped = format!("\"{}\"", trimmed.replace('"', "\"\""));
        let mut stmt = self
            .conn
            .prepare(
                "SELECT f.chat_id, COALESCE(c.title, ''), snippet(chat_messages_fts, 1, '[', ']', '...', 12) FROM chat_messages_fts f LEFT JOIN chats c ON c.id = f.chat_id WHERE chat_messages_fts MATCH ?1 LIMIT ?2",
            )
            .map_err(|e| format!("db prepare fts: {e}"))?;
        let rows = stmt
            .query_map(params![escaped, limit.clamp(1, 50) as i64], |row| {
                Ok(ChatHit {
                    chat_id: row.get(0)?,
                    title: row.get(1)?,
                    excerpt: row.get(2)?,
                })
            })
            .map_err(|e| format!("db query fts: {e}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("db row hit: {e}"))?);
        }
        Ok(out)
    }
}

fn current_counter(conn: &Connection, key: &str) -> Result<u64, String> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| format!("db read counter: {e}"))?;
    raw.as_deref()
        .unwrap_or("0")
        .parse()
        .map_err(|_| "invalid db counter".into())
}

fn next_counter(tx: &Transaction<'_>, key: &str) -> Result<u64, String> {
    let next = current_counter(tx, key)?
        .checked_add(1)
        .ok_or("db counter exhausted")?;
    tx.execute(
        "INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, next.to_string()],
    ).map_err(|e| format!("db write counter: {e}"))?;
    Ok(next)
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests;
