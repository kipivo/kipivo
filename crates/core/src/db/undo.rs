//! The headless CLI and fs.write share a write-ahead undo journal. Desktop
//! agent writes use the Go broker's separate per-turn approval and undo batch.

use std::path::Path;

use kipivo_security::paths::canonical_root;
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

use super::{CoreDb, next_counter, now_unix_ms};
use crate::storage::{self, WriteResult};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedWrite {
    #[serde(flatten)]
    pub file: WriteResult,
    pub undo_id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UndoEntry {
    path: String,
    before_text: Option<String>,
    after_sha256: String,
}

impl CoreDb {
    pub fn write_file(
        &self,
        root: &Path,
        path: &str,
        text: &str,
        expected: Option<&str>,
    ) -> Result<TrackedWrite, String> {
        storage::validate_file_text(text)?;
        let root = canonical_root(root.to_str().ok_or("invalid project root")?)?;
        let before = storage::read_existing(&root, path)?;
        let (before_text, previous_hash) = before.map_or_else(
            || (None, String::new()),
            |file| (Some(file.text), file.sha256),
        );
        if expected.is_some_and(|sha| sha != previous_hash) {
            return Err("conflict: file changed since last read".into());
        }
        let entry = UndoEntry {
            path: path.to_owned(),
            before_text,
            after_sha256: storage::sha256_hex(text.as_bytes()),
        };
        // Commit the previous contents before replacing the file. A crash may
        // leave an unused receipt, but cannot erase the only copy of the file.
        let undo_id = self.record_undo(&root, &entry)?;
        // Serialize replacement with other profile writers, rechecking the
        // snapshot after taking the lock. A failed replacement retires its ID.
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let recorded: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM undo_batches WHERE id = ?1)",
                    [&undo_id],
                    |row| row.get(0),
                )
                .map_err(|e| format!("db check undo: {e}"))?;
            if !recorded {
                return Err("conflict: undo receipt already consumed".into());
            }
            let write = storage::write_project_file(&root, path, text, Some(&previous_hash));
            if write.is_err() {
                delete_receipt(tx, &undo_id)?;
            }
            Ok(write.map(|file| TrackedWrite { file, undo_id }))
        })?
    }

    fn record_undo(&self, root: &Path, entry: &UndoEntry) -> Result<String, String> {
        let root = root.to_str().ok_or("invalid project root")?;
        let encoded = serde_json::to_string(&[entry]).map_err(|_| "cannot encode undo")?;
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let seq = next_counter(tx, "undo_seq")?;
            let id = format!("undo-{seq}");
            tx.execute(
                "INSERT INTO undo_batches(id, root, entries_json, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![id, root, encoded, now_unix_ms()],
            )
            .map_err(|e| format!("db insert undo: {e}"))?;
            Ok(id)
        })
    }

    pub fn undo_write(&self, id: &str) -> Result<Option<usize>, String> {
        self.transaction(TransactionBehavior::Immediate, |tx| {
            let record: Option<(String, String)> = tx
                .query_row(
                    "SELECT root, entries_json FROM undo_batches WHERE id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| format!("db get undo: {e}"))?;
            let Some((root, raw)) = record else {
                return Ok(None);
            };
            // The Rust writer records one path per receipt. Legacy records
            // without an after-hash cannot establish whether a file changed.
            let [entry]: [UndoEntry; 1] = serde_json::from_str(&raw)
                .map_err(|_| "undo record has no verifiable file revision")?;
            let root = Path::new(&root);
            let current = storage::read_existing(root, &entry.path)?;
            let restored = if current.as_ref().map(|s| &s.text) == entry.before_text.as_ref() {
                // A previous restore may have finished before a process exit.
                0
            } else {
                if current.as_ref().map(|f| &f.sha256) != Some(&entry.after_sha256) {
                    return Err("conflict: file changed since the tracked write".into());
                }
                if let Some(text) = entry.before_text {
                    storage::write_project_file(
                        root,
                        &entry.path,
                        &text,
                        Some(&entry.after_sha256),
                    )?;
                } else {
                    storage::remove_project_file(root, &entry.path, &entry.after_sha256)?;
                }
                1
            };
            delete_receipt(tx, id)?;
            Ok(Some(restored))
        })
    }
}

fn delete_receipt(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<(), String> {
    tx.execute("DELETE FROM undo_batches WHERE id = ?1", [id])
        .map_err(|e| format!("db delete undo: {e}"))?;
    Ok(())
}
