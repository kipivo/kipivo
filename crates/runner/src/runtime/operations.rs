use super::*;
impl Runtime {
    pub(super) fn execute_tool(
        &mut self,
        id: String,
        call_id: String,
        tool_name: String,
        arguments_json: String,
        timeout_ms: Option<u64>,
    ) {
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
                    execute_bot_shell(&rec.worktree_path, &arguments_json, env, timeout_ms, stop)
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
    pub(super) fn run_checks(
        &mut self,
        id: String,
        check_id: String,
        digest: String,
        base_sha: Option<String>,
    ) {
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
    pub(super) fn merge(
        &mut self,
        id: String,
        strategy: kipivo_wire::MergeStrategy,
        expected_head_sha: String,
        digest: String,
    ) {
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
    pub(super) fn restore(
        &mut self,
        id: String,
        checkpoint_id: String,
        restore_id: String,
        commit_sha: String,
    ) {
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
}
