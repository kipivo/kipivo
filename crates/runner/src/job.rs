use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

use crate::executor::{AgentExecutor, Task};
use crate::git::Checkout;
use crate::process::{self, ProcessError};
use crate::spool::Spool;
use crate::wire::{ArtifactKind, ExecutionError, Finished, MAX_ARTIFACT_BYTES, RunnerMessage};

pub(crate) const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(120);
const CHECK_OUTPUT: usize = 4 * 1024;

#[derive(Clone)]
pub(crate) struct Events {
    pub(crate) spool: Arc<Mutex<Spool>>,
    pub(crate) ready: Arc<tokio::sync::Notify>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Outcome {
    Ready {
        head: String,
        summary: String,
        diff: String,
        diff_truncated: bool,
        checks: String,
    },
    Failed {
        code: ExecutionError,
        summary: String,
    },
    Cancelled,
    Merged {
        head: String,
        sha: String,
    },
}

impl Outcome {
    pub(crate) fn messages(&self, run: &str) -> Vec<RunnerMessage> {
        let (artifact, finished) = match self {
            Self::Ready {
                head,
                summary,
                diff,
                diff_truncated,
                checks,
            } => (
                vec![
                    RunnerMessage::Artifact {
                        run_id: run.into(),
                        kind: ArtifactKind::Diff,
                        content: diff.clone(),
                        truncated: *diff_truncated,
                    },
                    RunnerMessage::Artifact {
                        run_id: run.into(),
                        kind: ArtifactKind::Checks,
                        content: checks.clone(),
                        truncated: false,
                    },
                ],
                Finished::Ok {
                    run_id: run.into(),
                    head_sha: head.clone(),
                    summary: summary.clone(),
                },
            ),
            Self::Failed { code, summary } => (
                Vec::new(),
                Finished::Error {
                    run_id: run.into(),
                    head_sha: None,
                    summary: summary.clone(),
                    error_code: *code,
                },
            ),
            Self::Cancelled => return vec![RunnerMessage::Cancelled { run_id: run.into() }],
            Self::Merged { sha, .. } => {
                return vec![RunnerMessage::Merged {
                    run_id: run.into(),
                    merged_sha: sha.clone(),
                }];
            }
        };
        artifact
            .into_iter()
            .chain([RunnerMessage::Finished(finished)])
            .collect()
    }

    pub(crate) fn failed(code: ExecutionError, summary: String) -> Self {
        Self::Failed {
            code,
            summary: bounded(summary, 16 * 1024).0,
        }
    }
}

#[derive(Deserialize, Default)]
struct Checks {
    #[serde(default)]
    checks: BTreeMap<String, String>,
}

pub(crate) struct Job {
    pub(crate) checkout: Checkout,
    pub(crate) base_sha: String,
    pub(crate) parent: Option<String>,
    pub(crate) task: Task,
    pub(crate) executor: Arc<dyn AgentExecutor>,
    pub(crate) events: Events,
}

impl Job {
    pub(crate) async fn run(self, cancel: CancellationToken) -> Outcome {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Outcome::Cancelled,
            result = tokio::time::timeout(RUN_TIMEOUT, self.execute(cancel.clone())) => match result {
                Ok(Ok(outcome)) => outcome,
                Ok(Err(error)) => Outcome::failed(ExecutionError::ExecutorFailed, format!("{error:#}")),
                Err(_) => Outcome::failed(ExecutionError::Timeout, "Run timed out".into()),
            }
        }
    }

    async fn execute(self, cancel: CancellationToken) -> Result<Outcome> {
        // The base is a trusted default-branch commit even when a child starts at the parent's head.
        let config = self.checkout.checks_config(&self.base_sha).await?;
        let checks: Checks = toml::from_str(&config).context("invalid .kipivo.toml")?;
        anyhow::ensure!(checks.checks.len() <= 32, "too many checks (maximum 32)");
        self.checkout
            .add(&self.base_sha, self.parent.as_deref())
            .await?;
        emit(
            &self.events,
            "executor.started",
            json!({"executor": self.executor.name()}),
        )?;
        let summary = match self.executor.run(self.task, cancel.clone()).await {
            Ok(summary) => bounded(summary, 16 * 1024).0,
            Err(ProcessError::Timeout) => {
                return Ok(Outcome::failed(
                    ExecutionError::Timeout,
                    "Executor timed out".into(),
                ));
            }
            Err(ProcessError::Cancelled) => return Ok(Outcome::Cancelled),
            Err(ProcessError::Io(error)) => return Err(error),
        };
        emit(
            &self.events,
            "executor.completed",
            json!({"summary": summary}),
        )?;
        let head = self.checkout.snapshot(&summary).await?;
        let mut results = Vec::new();
        for (name, script) in checks.checks {
            emit(&self.events, "check.started", json!({"name": name}))?;
            let mut command = process::command("/bin/sh", &self.checkout.worktree);
            command.args(["-c", &script]);
            let result = match process::run(command, None, CHECK_OUTPUT, CHECK_TIMEOUT, &cancel)
                .await
            {
                Ok(output) => {
                    let (stdout, stdout_truncated) = bounded(output.stdout, CHECK_OUTPUT);
                    let (stderr, stderr_truncated) = bounded(output.stderr, CHECK_OUTPUT);
                    json!({"name": name, "status": if output.status.success() { "passed" } else { "failed" }, "exitCode": output.status.code(), "stdout": stdout, "stderr": stderr, "truncated": output.truncated || stdout_truncated || stderr_truncated})
                }
                Err(ProcessError::Timeout) => json!({"name": name, "status": "timeout"}),
                Err(ProcessError::Cancelled) => return Ok(Outcome::Cancelled),
                Err(ProcessError::Io(error)) => {
                    json!({"name": name, "status": "failed", "message": error.to_string()})
                }
            };
            emit(
                &self.events,
                "check.completed",
                json!({"name": name, "status": result["status"]}),
            )?;
            results.push(result);
        }
        let diff = self.checkout.diff(&head).await?;
        let (content, truncated) = bounded(diff.stdout, MAX_ARTIFACT_BYTES);
        let checks = serde_json::to_string(&results)?;
        anyhow::ensure!(
            checks.len() <= MAX_ARTIFACT_BYTES,
            "checks artifact exceeded its limit"
        );
        Ok(Outcome::Ready {
            head,
            summary,
            diff: content,
            diff_truncated: diff.truncated || truncated,
            checks,
        })
    }
}

fn emit(events: &Events, kind: &str, payload: serde_json::Value) -> Result<()> {
    events
        .spool
        .lock()
        .expect("event spool lock")
        .emit(kind, payload)?;
    events.ready.notify_one();
    Ok(())
}

fn bounded(mut value: String, maximum: usize) -> (String, bool) {
    let truncated = value.len() > maximum;
    value.truncate(value.floor_char_boundary(maximum));
    (value, truncated)
}
