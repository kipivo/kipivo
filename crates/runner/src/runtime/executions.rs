use super::*;
impl Runtime {
    pub(super) fn start_execution(
        &mut self,
        id: String,
        project_kind: ProjectKind,
        environment: Option<kipivo_wire::BotEnvironment>,
        root_path: String,
        base_sha: Option<String>,
    ) {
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
                prepare_execution_workspace(&dir, &id, project_kind, &root, base_sha.as_deref())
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
    pub(super) fn reconcile(
        &mut self,
        execution_ids: Vec<String>,
        workspaces: Vec<kipivo_wire::ReconcileWorkspace>,
        inventory: Option<kipivo_wire::ControllerInventory>,
    ) {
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
}
