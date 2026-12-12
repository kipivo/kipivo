use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use kipivo_wire::{BotEnvironment, ReconcileEntry, ReconcileExecutionState};
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct ExecutionRecord {
    pub execution_id: String,
    pub root_path: PathBuf,
    pub worktree_path: PathBuf,
    pub branch_name: Option<String>,
    pub base_sha: Option<String>,
    pub is_git: bool,
    pub environment: Option<BotEnvironment>,
    pub cancelled: Arc<AtomicBool>,
    pub busy: Arc<AtomicBool>,
    pub state: ReconcileExecutionState,
    pub last_spool_seq: u64,
}

impl ExecutionRecord {
    pub fn valid_target(&self) -> bool {
        if self.worktree_path.is_symlink() || !self.worktree_path.is_dir() {
            return false;
        }
        if self.environment.is_none() {
            return true;
        }
        // Core grants a canonical folder. A replaced ancestor must revoke the grant.
        if self.root_path.canonicalize().as_ref().ok() != Some(&self.root_path) {
            return false;
        }
        let metadata = self.root_path.join(".git");
        if !self.is_git {
            return self.root_path == self.worktree_path
                && fs::symlink_metadata(metadata)
                    .is_err_and(|err| err.kind() == std::io::ErrorKind::NotFound);
        }
        let pointer = self.worktree_path.join(".git");
        let expected = metadata.join("worktrees").join(&self.execution_id);
        !self.worktree_path.parent().is_none_or(Path::is_symlink)
            && !pointer.is_symlink()
            && pointer.is_file()
            && expected.canonicalize().as_ref().ok() == Some(&expected)
            && fs::read_to_string(pointer).is_ok_and(|content| {
                content.trim_end().strip_prefix("gitdir: ").map(Path::new)
                    == Some(expected.as_path())
            })
    }

    pub fn finish(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        self.state = ReconcileExecutionState::Completed;
    }
}

pub struct SpoolStore {
    spool_dir: PathBuf,
    executions: HashMap<String, ExecutionRecord>,
}

impl SpoolStore {
    pub fn new(state_dir: &Path) -> Result<Self, String> {
        let spool_dir = state_dir.join("spool");
        fs::create_dir_all(&spool_dir)
            .map_err(|err| format!("failed to create spool dir: {err}"))?;
        Ok(Self {
            spool_dir,
            executions: HashMap::new(),
        })
    }

    pub fn register_execution(&mut self, record: ExecutionRecord) {
        self.executions.insert(record.execution_id.clone(), record);
    }

    pub fn get(&self, execution_id: &str) -> Option<&ExecutionRecord> {
        self.executions.get(execution_id)
    }

    pub fn get_mut(&mut self, execution_id: &str) -> Option<&mut ExecutionRecord> {
        self.executions.get_mut(execution_id)
    }

    pub fn append_event(
        &mut self,
        execution_id: &str,
        kind: &str,
        payload: &Value,
    ) -> Result<u64, String> {
        let next_seq = match self.executions.get_mut(execution_id) {
            Some(rec) => {
                rec.last_spool_seq += 1;
                rec.last_spool_seq
            }
            None => 1,
        };
        let path = self.spool_dir.join(format!("{execution_id}.jsonl"));
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|err| format!("failed to open spool file {}: {err}", path.display()))?;
        let line = serde_json::json!({
            "executionId": execution_id,
            "spoolSeq": next_seq,
            "kind": kind,
            "payload": payload,
        });
        writeln!(file, "{line}").map_err(|err| format!("failed to write spool: {err}"))?;
        Ok(next_seq)
    }

    pub fn reconcile(&self, execution_ids: &[String]) -> Vec<ReconcileEntry> {
        execution_ids
            .iter()
            .map(|id| match self.executions.get(id) {
                Some(rec) => ReconcileEntry {
                    execution_id: id.clone(),
                    state: rec.state,
                    last_spool_seq: rec.last_spool_seq,
                },
                None => ReconcileEntry {
                    execution_id: id.clone(),
                    state: ReconcileExecutionState::Unknown,
                    last_spool_seq: 0,
                },
            })
            .collect()
    }
}
