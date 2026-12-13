mod executions;
mod operations;
use crate::{
    RunnerConfig, now_iso_approx,
    pool::ConcurrencyPool,
    pty::PtyManager,
    sandbox,
    spool::{ExecutionRecord, SpoolStore},
    workers::{Output, Workers},
    worktree::*,
};
use crossbeam_channel::Sender;
use kipivo_wire::{
    CoreToRunnerMessage as In, ProjectKind, ReconcileExecutionState, RunnerExecutionOutcome,
    RunnerToCoreMessage as Out,
};
use serde_json::json;
use std::{path::PathBuf, time::Instant};

pub struct Runtime {
    pub spool: SpoolStore,
    pub pool: ConcurrencyPool,
    pub ptys: PtyManager,
    pub workers: Workers,
    tx: Sender<Out>,
    checks: std::collections::HashMap<String, String>,
    dir: PathBuf,
}
fn failure(id: String, reason: String) -> Out {
    Out::ExecutionCompleted {
        execution_id: id,
        outcome: RunnerExecutionOutcome::Failed,
        head_sha: None,
        error_message: Some(reason),
        completed_at: now_iso_approx(),
    }
}
fn tool_result(
    execution_id: String,
    call_id: String,
    started: Instant,
    result: Result<String, String>,
) -> Out {
    Out::ToolResult {
        execution_id,
        call_id,
        ok: result.is_ok(),
        output_json: result.unwrap_or_else(|err| json!({"error":err}).to_string()),
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(0),
    }
}
impl Runtime {
    pub fn new(cfg: &RunnerConfig, tx: Sender<Out>, data: Sender<Out>) -> Self {
        Self {
            spool: SpoolStore::new(&cfg.state_dir).expect("initialize spool store"),
            pool: ConcurrencyPool::new(cfg.max_concurrency),
            ptys: PtyManager::new(data, tx.clone()),
            workers: Workers::new(cfg.max_concurrency),
            tx,
            checks: Default::default(),
            dir: cfg.state_dir.clone(),
        }
    }
    fn emit(&self, msg: Out) {
        let _ = self.tx.send(msg);
    }
    fn release(&mut self, id: String, cancel: bool) {
        if self.workers.interrupt(&id, cancel) {
            return;
        }
        self.pool.release(&id);
        if let Some(rec) = self.spool.get_mut(&id) {
            rec.finish();
        }
        if cancel {
            self.emit(Out::ExecutionCompleted {
                execution_id: id,
                outcome: RunnerExecutionOutcome::Cancelled,
                head_sha: None,
                error_message: None,
                completed_at: now_iso_approx(),
            });
        }
    }
    fn accept(&self, rec: &ExecutionRecord) {
        self.emit(Out::ExecutionAccepted {
            execution_id: rec.execution_id.clone(),
            worktree_path: rec.worktree_path.to_string_lossy().into_owned(),
            base_sha: rec.base_sha.clone(),
            accepted_at: now_iso_approx(),
        });
    }
    fn event(&mut self, id: String, kind: &str, payload: serde_json::Value) {
        let seq = self.spool.append_event(&id, kind, &payload).unwrap_or(1);
        self.emit(Out::ExecutionEvent {
            execution_id: id,
            spool_seq: seq,
            at: now_iso_approx(),
            kind: kind.into(),
            payload_json: payload.to_string(),
        });
    }
    pub fn complete(&mut self, (id, output): (String, Output)) {
        let active = self.workers.finish(&id);
        self.checks.remove(&id);
        match output {
            Output::Prepared(rec) => {
                if !active.release {
                    self.accept(&rec);
                }
                self.spool.register_execution(rec);
            }
            Output::Message(msg) => {
                if matches!(msg, Out::ExecutionCompleted { .. }) {
                    self.pool.release(&id);
                }
                if !active.cancel || matches!(msg, Out::ToolResult { .. }) {
                    self.emit(msg);
                }
            }
            Output::Checkpoint(call_id, sha, msg) => {
                self.emit(Out::CheckpointCreated {
                    execution_id: id.clone(),
                    call_id,
                    commit_sha: sha,
                });
                self.emit(msg);
            }
            Output::Event(kind, payload) => self.event(id.clone(), kind, payload),
        }
        if active.release {
            self.release(id, active.cancel);
        }
    }
    pub fn shutdown(&mut self) {
        self.workers.stop();
        self.ptys.shutdown_all();
        while !self.workers.is_empty() {
            if let Ok(done) = self.workers.done.recv() {
                self.complete(done)
            } else {
                break;
            }
        }
        for id in self.pool.drain_all() {
            self.release(id, false);
        }
    }
    fn available(&self, id: &str) -> Option<ExecutionRecord> {
        let rec = self.spool.get(id)?;
        (self.workers.available(id, &rec.worktree_path) && rec.valid_target()).then(|| rec.clone())
    }
    pub fn handle(&mut self, msg: In) {
        match msg {
            In::ExecutionStart {
                execution_id: id,
                project_kind,
                environment,
                root_path,
                base_sha,
                ..
            } => self.start_execution(id, project_kind, environment, root_path, base_sha),
            In::ExecutionRelease { execution_id } => self.release(execution_id, false),
            In::ExecutionCancel { execution_id, .. } => self.release(execution_id, true),
            In::ApprovalResolved { .. } => {}
            In::ToolExec {
                execution_id: id,
                call_id,
                tool_name,
                arguments_json,
                timeout_ms,
            } => self.execute_tool(id, call_id, tool_name, arguments_json, timeout_ms),
            In::CheckRun {
                execution_id: id,
                check_id,
                digest,
                base_sha,
            } => self.run_checks(id, check_id, digest, base_sha),
            In::MergeExecute {
                execution_id: id,
                strategy,
                expected_head_sha,
                digest,
            } => self.merge(id, strategy, expected_head_sha, digest),
            In::CheckpointRestore {
                execution_id: id,
                checkpoint_id,
                restore_id,
                commit_sha,
            } => self.restore(id, checkpoint_id, restore_id, commit_sha),
            In::PtyOpen {
                pty_id,
                execution_id,
                cwd,
                cols,
                rows,
                command,
                ..
            } => {
                if execution_id.as_deref().is_some_and(|id| {
                    self.spool
                        .get(id)
                        .is_none_or(|rec| rec.environment.is_some())
                }) {
                    return;
                }
                if self
                    .ptys
                    .open(pty_id.clone(), &PathBuf::from(cwd), cols, rows, command)
                    .is_err()
                {
                    self.emit(Out::PtyExited {
                        pty_id,
                        exit_code: None,
                        signal: None,
                    });
                }
            }
            In::PtyWrite {
                pty_id,
                data_base64,
            } => {
                let _ = self.ptys.write(&pty_id, &data_base64);
            }
            In::PtyResize { pty_id, cols, rows } => {
                let _ = self.ptys.resize(&pty_id, cols, rows);
            }
            In::PtySignal { pty_id, signal } => {
                let _ = self.ptys.signal(&pty_id, signal);
            }
            In::PtySnapshotRequest { pty_id } => {
                self.emit(self.ptys.snapshot(&pty_id).unwrap_or(Out::PtyExited {
                    pty_id,
                    exit_code: None,
                    signal: None,
                }));
            }
            In::PtyClose { pty_id } => {
                self.ptys.close(&pty_id);
            }
            In::ExecutionReconcile {
                execution_ids,
                workspaces,
                inventory,
            } => self.reconcile(execution_ids, workspaces, inventory),
            In::RunnerShutdown { .. } => self.shutdown(),
        }
    }
}
