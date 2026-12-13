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
            } => {
                let root = PathBuf::from(root_path);
                let git = project_kind == ProjectKind::Git;
                if let Some(rec) = self.spool.get(&id) {
                    if rec.environment == environment
                        && rec.root_path == root
                        && rec.is_git == git
                        && rec.state == ReconcileExecutionState::Running
                        && rec.valid_target()
                    {
                        self.accept(rec)
                    } else {
                        self.emit(failure(id, "Cannot change or reopen an execution".into()))
                    }
                    return;
                }
                let target = if git {
                    self.dir.join("worktrees").join(&id)
                } else {
                    root.clone()
                };
                if !self.workers.available(&id, &target) {
                    self.emit(failure(id, "Execution worker busy".into()));
                    return;
                }
                if let Err(e) = self.pool.try_acquire(&id) {
                    self.emit(failure(id, e));
                    return;
                }
                let dir = self.dir.clone();
                self.workers.submit(id.clone(), target, None, move |_| {
                    let prepare = || {
                        if let Some(env) = environment {
                            if root.canonicalize().as_ref().ok() != Some(&root)
                                || root.join(".git").is_symlink()
                                || root.join(".git").is_dir() != git
                            {
                                return Err("Unsafe Bot target".into());
                            }
                            sandbox::validate(env)?;
                        }
                        prepare_execution_workspace(
                            &dir,
                            &id,
                            project_kind,
                            &root,
                            base_sha.as_deref(),
                        )
                    };
                    match prepare() {
                        Ok(p) => Output::Prepared(ExecutionRecord {
                            execution_id: id,
                            root_path: root,
                            worktree_path: p.worktree_path,
                            branch_name: p.branch_name,
                            base_sha: p.base_sha,
                            is_git: git,
                            environment,
                            state: ReconcileExecutionState::Running,
                            last_spool_seq: 0,
                        }),
                        Err(e) => Output::Message(failure(id, e)),
                    }
                });
            }
            In::ExecutionRelease { execution_id } => self.release(execution_id, false),
            In::ExecutionCancel { execution_id, .. } => self.release(execution_id, true),
            In::ApprovalResolved { .. } => {}
            In::ToolExec {
                execution_id: id,
                call_id,
                tool_name,
                arguments_json,
                timeout_ms,
            } => {
                let started = Instant::now();
                let Some(rec) = self
                    .available(&id)
                    .filter(|r| r.state == ReconcileExecutionState::Running)
                else {
                    self.emit(tool_result(
                        id,
                        call_id,
                        started,
                        Err("Inactive, invalid or busy execution".into()),
                    ));
                    return;
                };
                self.workers.submit(
                    id.clone(),
                    rec.worktree_path.clone(),
                    timeout_ms,
                    move |stop| {
                        let result = if !rec.is_git
                            && matches!(tool_name.as_str(), "git_diff" | "checkpoint_create")
                        {
                            Err("Git tools require a managed worktree".into())
                        } else if let Some(env) = rec.environment
                            && matches!(tool_name.as_str(), "bash" | "shell")
                        {
                            execute_bot_shell(
                                &rec.worktree_path,
                                &arguments_json,
                                env,
                                timeout_ms,
                                stop,
                            )
                        } else {
                            execute_scoped_tool(
                                &rec.worktree_path,
                                &tool_name,
                                &arguments_json,
                                rec.environment.is_some(),
                            )
                        };
                        if tool_name == "checkpoint_create"
                            && let Ok(raw) = &result
                            && let Ok(v) = serde_json::from_str::<serde_json::Value>(raw)
                            && v["committed"] == true
                            && let Some(sha) = v["commitSha"].as_str()
                        {
                            return Output::Checkpoint(
                                call_id.clone(),
                                sha.to_owned(),
                                tool_result(id, call_id, started, result),
                            );
                        }
                        Output::Message(tool_result(id, call_id, started, result))
                    },
                );
            }
            In::CheckRun {
                execution_id: id,
                check_id,
                digest,
                base_sha,
            } => {
                let Some(rec) = self.available(&id) else {
                    self.event(id, "check.failed", json!({"checkId":check_id,"ok":false}));
                    return;
                };
                self.checks.insert(id.clone(), check_id.clone());
                self.workers.submit(id,rec.worktree_path.clone(),None,move|stop|{
                    let outcome=(|| -> Result<bool,String> {
                        if !rec.is_git || base_sha!=rec.base_sha || review_tree(&rec.worktree_path)?!=digest {
                            return Err("Review changed".into());
                        }
                        let results=run_trusted_checks(&rec.root_path,&rec.worktree_path,true,rec.base_sha.as_deref(),rec.environment,stop)?;
                        if review_tree(&rec.worktree_path)?!=digest {
                            return Err("Files changed during checks".into());
                        }
                        Ok(results.is_empty())
                    })();
                    let kind=if outcome.is_ok(){"check.completed"}else{"check.failed"};
                    let payload=json!({"checkId":check_id,"ok":outcome.is_ok(),"unconfigured":outcome==Ok(true)});
                    Output::Event(kind,payload)
                });
            }
            In::MergeExecute {
                execution_id: id,
                strategy,
                expected_head_sha,
                digest,
            } => {
                let Some(rec) = self
                    .available(&id)
                    .filter(|r| self.workers.available(&id, &r.root_path))
                else {
                    self.emit(failure(id, "Unsafe or busy worktree".into()));
                    return;
                };
                self.workers
                    .submit(id.clone(), rec.root_path.clone(), None, move |_| {
                        let merged = rec
                            .branch_name
                            .as_deref()
                            .ok_or_else(|| "merge requires git worktree execution".to_string())
                            .and_then(|branch| {
                                merge_worktree_branch(
                                    &rec.root_path,
                                    &rec.worktree_path,
                                    branch,
                                    strategy,
                                    &expected_head_sha,
                                    &digest,
                                )
                            });
                        Output::Message(match merged {
                            Ok(sha) => Out::ExecutionCompleted {
                                execution_id: id,
                                outcome: RunnerExecutionOutcome::Succeeded,
                                head_sha: Some(sha),
                                error_message: None,
                                completed_at: now_iso_approx(),
                            },
                            Err(e) => failure(id, e),
                        })
                    });
            }
            In::CheckpointRestore {
                execution_id: id,
                checkpoint_id,
                restore_id,
                commit_sha,
            } => {
                let key = id.clone();
                let response = move |ok| Out::CheckpointRestored {
                    execution_id: id,
                    checkpoint_id,
                    restore_id,
                    ok,
                };
                let Some(rec) = self.available(&key).filter(|r| r.is_git) else {
                    self.emit(response(false));
                    return;
                };
                self.workers
                    .submit(key, rec.worktree_path.clone(), None, move |_| {
                        Output::Message(response(
                            restore_checkpoint(&rec.worktree_path, &commit_sha).is_ok(),
                        ))
                    });
            }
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
            } => {
                let active_check_ids = inventory.map(|current| {
                    self.ptys.retain(&current.pty_ids);
                    for id in self.pool.unclaimed(&execution_ids) {
                        self.release(id, false);
                    }
                    self.checks.values().cloned().collect()
                });
                // Reattach existing worktrees only. Never recreate files or restart tools here.
                for workspace in workspaces {
                    let id = workspace.execution_id;
                    let root_path = PathBuf::from(workspace.root_path);
                    let worktree_path = PathBuf::from(workspace.worktree_path);
                    let is_git = workspace.base_sha.is_some();
                    let expected = if is_git {
                        self.dir.join("worktrees").join(&id)
                    } else {
                        root_path.clone()
                    };
                    if self.spool.get(&id).is_some()
                        || worktree_path != expected
                        || !worktree_path.is_dir()
                        || worktree_path.is_symlink()
                        || root_path.is_symlink()
                        || id.is_empty()
                        || !id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                        || (workspace.resume
                            && workspace
                                .environment
                                .is_some_and(|env| sandbox::validate(env).is_err()))
                    {
                        continue;
                    }
                    let state = if workspace.resume {
                        if self.pool.try_acquire(&id).is_err() {
                            continue;
                        }
                        ReconcileExecutionState::Running
                    } else {
                        ReconcileExecutionState::Completed
                    };
                    self.spool.register_execution(ExecutionRecord {
                        branch_name: is_git.then(|| format!("kipivo/{id}")),
                        execution_id: id,
                        root_path,
                        worktree_path,
                        base_sha: workspace.base_sha,
                        is_git,
                        environment: workspace.environment,
                        state,
                        last_spool_seq: 0,
                    });
                }
                let entries = self.spool.reconcile(&execution_ids);
                self.emit(Out::ExecutionReconcileResult {
                    entries,
                    active_check_ids,
                });
            }
            In::RunnerShutdown { .. } => self.shutdown(),
        }
    }
}
