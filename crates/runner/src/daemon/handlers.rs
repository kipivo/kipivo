use super::store::private_run_dir;
use super::{Daemon, Record, Run, Worker};
use crate::{
    directory::verify_directory_binding,
    executor::{RunInputPort, Task},
    git::Checkout,
    job::{Job, JobTarget, Outcome, duration_ms},
    logging::{Level, Logger},
    state::ProjectKind,
    wire::{
        ExecutionError, MergeError, MergeStrategy, MergeTimings, RunnerMessage, ServerMessage,
        valid_id,
    },
};
use anyhow::{Context, Result, ensure};
use std::fs;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

impl Daemon {
    pub(super) async fn start(&mut self, message: ServerMessage) -> Result<String> {
        let ServerMessage::Start {
            run_id,
            project_id,
            prompt,
            feedback,
            executor,
            model,
            base_ref,
            parent_head_sha,
            attachment_ids,
            flow_mode,
            profile,
            webhook_isolation,
        } = message
        else {
            unreachable!()
        };
        ensure!(
            valid_id(&run_id) && valid_id(&project_id),
            "invalid run or project ID"
        );
        self.log
            .emit(Level::Info, "run", "Run received", Some(&run_id));
        let executor = self
            .executors
            .iter()
            .find(|item| item.name() == executor)
            .cloned();
        let flow_mode = flow_mode.unwrap_or_default();
        let required_isolation = webhook_isolation == Some(true);
        let executor = executor.filter(|executor| {
            executor.features().flow_modes.contains(&flow_mode)
                && (!required_isolation || executor.isolation_program().is_some())
        });

        let directory = self.home.0.join("runs").join(&run_id);
        private_run_dir(&directory)?;
        let subject = prompt
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("Kipivo run")
            .chars()
            .take(200)
            .collect();
        let expected_kind = if base_ref.is_some() {
            ProjectKind::Git
        } else {
            ProjectKind::Directory
        };
        let mut run = Run::open(
            directory,
            Record {
                project: Some(project_id.clone()),
                project_kind: expected_kind,
                base_sha: None,
                subject,
                outcome: None,
                cleanup: false,
            },
            self.ready.clone(),
        )?;
        let prepared = async {
            let binding = self
                .home
                .bindings()?
                .remove(&project_id)
                .context("project is not linked locally")?;
            let (target, cwd, base_sha) = match binding.kind {
                ProjectKind::Git => {
                    let expected_ref = base_ref
                        .as_deref()
                        .context("Git project run missing base_ref")?;
                    ensure!(
                        expected_ref == binding.default_branch,
                        "project default branch does not match its binding"
                    );
                    let checkout =
                        Checkout::resolve(&self.home, &binding, &project_id, &run_id).await?;
                    let base = checkout.default_head().await?;
                    let cwd = checkout.worktree.clone();
                    (
                        JobTarget::Git {
                            checkout,
                            base_sha: base.clone(),
                            parent: parent_head_sha,
                        },
                        cwd,
                        Some(base),
                    )
                }
                ProjectKind::Directory => {
                    ensure!(
                        base_ref.is_none(),
                        "directory project cannot accept a Git base_ref"
                    );
                    let path = verify_directory_binding(&binding)?;
                    let cwd = path.clone();
                    (JobTarget::Directory { path }, cwd, None)
                }
            };
            let profile = profile
                .as_deref()
                .map(|label| {
                    let agent = executor
                        .as_ref()
                        .and_then(|executor| executor.profile_agent())
                        .context("selected executor does not support account profiles")?;
                    crate::executor::terminal::profile_home(&self.home, agent, label)
                })
                .transpose()?;
            Ok::<_, anyhow::Error>((target, cwd, base_sha, profile))
        }
        .await;
        match prepared {
            Ok((target, cwd, base_sha, profile)) => {
                run.record.base_sha = base_sha;
                if let Some(executor) = executor {
                    run.save()?;
                    let features = executor.features();
                    let (input_port, inputs) = RunInputPort::channel(
                        features.steer == Some(true),
                        features.queue == Some(true),
                    );
                    let task = Task {
                        cwd,
                        prompt,
                        feedback,
                        model,
                        attachment_directory: None,
                        flow_mode,
                        profile,
                        isolation_program: executor.isolation_program(),
                        inputs,
                    };
                    let cancel = CancellationToken::new();
                    let job = Job {
                        target,
                        task,
                        executor,
                        events: run.events.clone(),
                        permissions: self.approvals.port(run_id.clone(), cancel.clone()),
                        file_transport: self.attachments.clone(),
                        run_id: run_id.clone(),
                        directory: run.directory.clone(),
                        attachment_ids: attachment_ids.unwrap_or_default(),
                    };
                    let result = tokio::spawn(job.run(cancel.clone()));
                    run.worker = Some(Worker {
                        cancel,
                        result,
                        inputs: input_port,
                    });
                } else {
                    run.record.outcome = Some(Outcome::failed(
                        ExecutionError::ExecutorFailed,
                        "Executor unavailable".into(),
                    ));
                }
            }
            Err(error) => {
                run.record.outcome = Some(Outcome::failed(
                    ExecutionError::BindingInvalid,
                    format!("{error:#}"),
                ));
            }
        }
        if run.worker.is_none() {
            run.save()?;
            if let Some(outcome) = &run.record.outcome {
                log_outcome(&self.log, &run_id, outcome);
            }
        }
        self.runs.insert(run_id.clone(), run);
        Ok(run_id)
    }

    pub(super) async fn cancel(&mut self, id: &str) -> Result<()> {
        self.log
            .emit(Level::Info, "run", "Cancellation received", Some(id));
        if let Some(run) = self.runs.get_mut(id) {
            if let Some(worker) = &run.worker {
                worker.cancel.cancel();
                return Ok(());
            }
            run.record.outcome = Some(Outcome::Cancelled);
            run.record.cleanup = true;
            run.save()?;
        } else {
            let directory = self.home.0.join("runs").join(id);
            private_run_dir(&directory)?;
            let run = Run::open(
                directory,
                Record {
                    project: None,
                    project_kind: ProjectKind::Git,
                    base_sha: None,
                    subject: String::new(),
                    outcome: Some(Outcome::Cancelled),
                    cleanup: false,
                },
                self.ready.clone(),
            )?;
            run.save()?;
            self.runs.insert(id.into(), run);
        }
        log_outcome(&self.log, id, &Outcome::Cancelled);
        self.clean_worktree(id).await;
        Ok(())
    }

    pub(super) async fn merge(
        &mut self,
        id: &str,
        head: &str,
        strategy: MergeStrategy,
    ) -> Result<RunnerMessage> {
        let conflicted = |error_code, message| {
            self.log.emit(Level::Warn, "merge", message, Some(id));
            RunnerMessage::Conflict {
                run_id: id.into(),
                error_code,
            }
        };
        let Some(run) = self.runs.get(id) else {
            return Ok(conflicted(
                MergeError::MergeConflict,
                "Merge blocked: run is unknown",
            ));
        };
        let summary = match &run.record.outcome {
            Some(Outcome::Merged {
                head: approved,
                sha,
                strategy: applied,
                timings,
            }) if approved == head && *applied == strategy => {
                return Ok(RunnerMessage::Merged {
                    run_id: id.into(),
                    merged_sha: sha.clone(),
                    timings: *timings,
                });
            }
            Some(Outcome::Ready {
                head: Some(approved),
                summary,
                ..
            }) if approved == head => summary.clone(),
            _ => {
                return Ok(conflicted(
                    MergeError::MergeConflict,
                    "Merge blocked: run is not ready at the approved head",
                ));
            }
        };
        let checkout = match self.checkout(id).await {
            Ok(Some(checkout)) => checkout,
            _ => {
                return Ok(conflicted(
                    MergeError::MergeConflict,
                    "Merge blocked: repository binding is invalid",
                ));
            }
        };
        let merge_start = Instant::now();
        let sha = match checkout
            .merge(id, head, &run.record.subject, &summary, strategy)
            .await
        {
            Ok(sha) => sha,
            Err(failure) => return Ok(conflicted(failure.code, failure.message)),
        };
        let timings = Some(MergeTimings {
            merge_ms: duration_ms(merge_start),
        });
        let run = self.runs.get_mut(id).expect("known run");
        run.record.outcome = Some(Outcome::Merged {
            head: head.into(),
            sha: sha.clone(),
            strategy,
            timings,
        });
        run.record.cleanup = true;
        run.save()?;
        self.log.emit(Level::Info, "merge", "Run merged", Some(id));
        self.clean_worktree(id).await;
        Ok(RunnerMessage::Merged {
            run_id: id.into(),
            merged_sha: sha,
            timings,
        })
    }

    async fn checkout(&self, id: &str) -> Result<Option<Checkout>> {
        if self.runs[id].record.project_kind != ProjectKind::Git {
            return Ok(None);
        }
        let Some(project) = self.runs[id]
            .record
            .project
            .as_deref()
            .filter(|_| self.runs[id].record.base_sha.is_some())
        else {
            return Ok(None);
        };
        let binding = self
            .home
            .bindings()?
            .remove(project)
            .context("project is no longer linked")?;
        if binding.kind != ProjectKind::Git {
            return Ok(None);
        }
        Ok(Some(
            Checkout::resolve(&self.home, &binding, project, id).await?,
        ))
    }

    async fn clean_worktree(&self, id: &str) -> bool {
        let result = async {
            if let Some(checkout) = self.checkout(id).await? {
                checkout.remove().await?;
            }
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if result.is_err() {
            self.log
                .emit(Level::Warn, "run", "Worktree cleanup failed", Some(id));
            return false;
        }
        self.log
            .emit(Level::Info, "run", "Worktree cleanup completed", Some(id));
        true
    }

    pub(super) async fn confirm_terminal(&mut self, id: &str) -> Result<()> {
        if let Some(worker) = self.runs.get_mut(id).and_then(|run| run.worker.take()) {
            worker.cancel.cancel();
            let _ = worker.result.await;
        }
        if self.runs.contains_key(id) && self.clean_worktree(id).await {
            let run = &self.runs[id];
            fs::remove_dir_all(&run.directory)?;
            self.runs.remove(id);
            self.log
                .emit(Level::Info, "run", "Terminal run state removed", Some(id));
        }
        Ok(())
    }

    pub(super) async fn collect(&mut self) -> Result<Vec<String>> {
        let finished = self
            .runs
            .iter()
            .filter_map(|(id, run)| {
                run.worker
                    .as_ref()
                    .filter(|worker| worker.result.is_finished())
                    .map(|_| id.clone())
            })
            .collect::<Vec<_>>();
        for id in &finished {
            self.finish_worker(id).await?;
        }
        Ok(finished)
    }

    async fn finish_worker(&mut self, id: &str) -> Result<()> {
        let run = self.runs.get_mut(id).expect("known run");
        let worker = run.worker.take().expect("active worker");
        let result = worker.result.await;
        let outcome = if worker.cancel.is_cancelled() {
            Outcome::Cancelled
        } else {
            result.unwrap_or_else(|_| {
                Outcome::failed(
                    ExecutionError::ExecutorFailed,
                    "Executor worker stopped unexpectedly".into(),
                )
            })
        };
        run.record.cleanup = !matches!(outcome, Outcome::Ready { .. });
        log_outcome(&self.log, id, &outcome);
        run.record.outcome = Some(outcome);
        run.save()?;
        if run.record.cleanup {
            self.clean_worktree(id).await;
        }
        Ok(())
    }

    pub(super) async fn shutdown(&mut self) -> Result<()> {
        let mut workers = Vec::new();
        for (id, run) in &mut self.runs {
            if let Some(worker) = run.worker.take() {
                worker.cancel.cancel();
                workers.push((id.clone(), worker));
            }
        }
        for (id, worker) in workers {
            let _ = worker.result.await;
            let run = self.runs.get_mut(&id).expect("known run");
            run.record.outcome = Some(Outcome::failed(
                ExecutionError::RunnerLost,
                "Daemon stopped during execution".into(),
            ));
            run.record.cleanup = true;
            run.save()?;
            self.log.emit(
                Level::Warn,
                "run",
                "Run interrupted by daemon shutdown",
                Some(&id),
            );
            self.clean_worktree(&id).await;
        }
        Ok(())
    }
}

fn log_outcome(log: &Logger, run_id: &str, outcome: &Outcome) {
    let (level, message) = match outcome {
        Outcome::Ready { .. } => (Level::Info, "Run completed and is ready for review"),
        Outcome::Cancelled => (Level::Info, "Run cancelled"),
        Outcome::Merged { .. } => (Level::Info, "Run merged"),
        Outcome::Failed { code, .. } => (
            Level::Warn,
            match code {
                ExecutionError::BindingInvalid => "Run failed: repository binding is invalid",
                ExecutionError::ExecutorFailed => "Run failed: executor failed or unavailable",
                ExecutionError::Timeout => "Run failed: execution timed out",
                ExecutionError::RunnerLost => "Run failed: runner stopped during execution",
            },
        ),
    };
    log.emit(level, "run", message, Some(run_id));
}
