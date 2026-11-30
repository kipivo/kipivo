use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

use crate::approvals::PermissionPort;
use crate::attachments::{AttachmentClient, MAX_FILE_BYTES};
use crate::executor::{AgentExecutor, Task};
use crate::git::Checkout;
use crate::process::{self, ProcessError};
use crate::spool::Events;
use crate::wire::{
    ArtifactKind, ExecutionError, Finished, MAX_ARTIFACT_BYTES, MergeStrategy, RunnerMessage,
};

pub(crate) const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(120);
const CHECK_OUTPUT: usize = 4 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Outcome {
    Ready {
        head: String,
        #[serde(default)]
        checkpoint_sha: Option<String>,
        summary: String,
        diff: String,
        diff_truncated: bool,
        #[serde(default)]
        diff_file_id: Option<String>,
        checks: String,
        #[serde(default)]
        preview_file_id: Option<String>,
    },
    Failed {
        code: ExecutionError,
        summary: String,
    },
    Cancelled,
    Merged {
        head: String,
        sha: String,
        #[serde(default)]
        strategy: MergeStrategy,
    },
}

impl Outcome {
    pub(crate) fn messages(&self, run: &str) -> Vec<RunnerMessage> {
        let (artifact, finished) = match self {
            Self::Ready {
                head,
                checkpoint_sha,
                summary,
                diff,
                diff_truncated,
                diff_file_id,
                checks,
                preview_file_id,
            } => (
                [
                    Some(RunnerMessage::Artifact {
                        run_id: run.into(),
                        kind: ArtifactKind::Diff,
                        content: diff.clone(),
                        truncated: *diff_truncated,
                        file_id: diff_file_id.clone(),
                    }),
                    Some(RunnerMessage::Artifact {
                        run_id: run.into(),
                        kind: ArtifactKind::Checks,
                        content: checks.clone(),
                        truncated: false,
                        file_id: None,
                    }),
                    preview_file_id
                        .as_ref()
                        .map(|file_id| RunnerMessage::Artifact {
                            run_id: run.into(),
                            kind: ArtifactKind::Preview,
                            content: String::new(),
                            truncated: false,
                            file_id: Some(file_id.clone()),
                        }),
                ]
                .into_iter()
                .flatten()
                .collect(),
                Finished::Ok {
                    run_id: run.into(),
                    head_sha: head.clone(),
                    checkpoint_sha: checkpoint_sha.clone(),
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
    artifact: Option<String>,
}

pub(crate) struct Job {
    pub(crate) checkout: Checkout,
    pub(crate) base_sha: String,
    pub(crate) parent: Option<String>,
    pub(crate) task: Task,
    pub(crate) executor: Arc<dyn AgentExecutor>,
    pub(crate) events: Events,
    pub(crate) permissions: PermissionPort,
    pub(crate) file_transport: Option<AttachmentClient>,
    pub(crate) run_id: String,
    pub(crate) directory: PathBuf,
    pub(crate) attachment_ids: Vec<String>,
}

impl Job {
    pub(crate) async fn run(self, cancel: CancellationToken) -> Outcome {
        match tokio::time::timeout(RUN_TIMEOUT, self.execute(cancel)).await {
            Ok(Ok(outcome)) => outcome,
            Ok(Err(error)) => Outcome::failed(ExecutionError::ExecutorFailed, format!("{error:#}")),
            Err(_) => Outcome::failed(ExecutionError::Timeout, "Run timed out".into()),
        }
    }

    async fn execute(mut self, cancel: CancellationToken) -> Result<Outcome> {
        if !self.attachment_ids.is_empty() {
            let client = self
                .file_transport
                .as_ref()
                .context("Attachment transport unavailable")?;
            self.task.attachment_directory = Some(tokio::select! {
                biased;
                _ = cancel.cancelled() => return Ok(Outcome::Cancelled),
                result = client.pull(&self.run_id, &self.directory, &self.attachment_ids) => result?,
            });
        }
        let checks = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(Outcome::Cancelled),
            checks = self.prepare() => checks?,
        };
        self.events.emit(
            "executor.started",
            json!({"executor": self.executor.name()}),
        )?;
        let summary = match self
            .executor
            .run(
                self.task,
                self.events.clone(),
                self.permissions,
                cancel.clone(),
            )
            .await
        {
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
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Ok(Outcome::Cancelled),
            result = Self::finalize(&self.checkout, &self.events, summary, checks, &cancel, self.file_transport.as_ref(), &self.run_id) => result,
        }
    }

    async fn prepare(&self) -> Result<Checks> {
        // The base is a trusted default-branch commit even when a child starts at the parent's head.
        let config = self.checkout.checks_config(&self.base_sha).await?;
        let checks: Checks = toml::from_str(&config).context("invalid .kipivo.toml")?;
        anyhow::ensure!(checks.checks.len() <= 32, "too many checks (maximum 32)");
        self.checkout
            .add(&self.base_sha, self.parent.as_deref())
            .await?;
        Ok(checks)
    }

    async fn finalize(
        checkout: &Checkout,
        events: &Events,
        summary: String,
        checks: Checks,
        cancel: &CancellationToken,
        transport: Option<&AttachmentClient>,
        run_id: &str,
    ) -> Result<Outcome> {
        events.emit("executor.completed", json!({"summary": summary}))?;
        let head = checkout.snapshot(&summary).await?;
        let mut results = Vec::new();
        for (name, script) in checks.checks {
            events.emit("check.started", json!({"name": name}))?;
            let mut command = process::command("/bin/sh", &checkout.worktree);
            command.args(["-c", &script]);
            let result = match process::run(command, None, CHECK_OUTPUT, CHECK_TIMEOUT, cancel)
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
            events.emit(
                "check.completed",
                json!({"name": name, "status": result["status"]}),
            )?;
            results.push(result);
        }
        let capture = if transport.is_some() {
            MAX_FILE_BYTES as usize
        } else {
            MAX_ARTIFACT_BYTES
        };
        let diff = checkout.diff(&head, capture).await?;
        let truncated = diff.stdout.len() > MAX_ARTIFACT_BYTES;
        let preview = &diff.stdout[..diff.stdout.len().min(MAX_ARTIFACT_BYTES)];
        let boundary = match std::str::from_utf8(preview) {
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            _ => preview.len(),
        };
        let (content, _) = bounded(
            String::from_utf8_lossy(&preview[..boundary]).into_owned(),
            MAX_ARTIFACT_BYTES,
        );
        let diff_file_id = match transport {
            Some(client) if truncated && !diff.truncated => client
                .upload_artifact(run_id, "diff", "changes.diff", "text/x-diff", diff.stdout)
                .await
                .ok(),
            _ => None,
        };
        let preview_file_id = match (transport, checks.artifact) {
            (Some(client), Some(path)) => {
                match publish_preview(checkout, client, run_id, &head, &path).await {
                    Ok(id) => id,
                    Err(_) => {
                        events.emit("artifact.unavailable", json!({"kind":"preview"}))?;
                        None
                    }
                }
            }
            _ => None,
        };
        let checks = serde_json::to_string(&results)?;
        anyhow::ensure!(
            checks.len() <= MAX_ARTIFACT_BYTES,
            "checks artifact exceeded its limit"
        );
        checkout.save_checkpoint(run_id, &head).await?;
        Ok(Outcome::Ready {
            checkpoint_sha: Some(head.clone()),
            head,
            summary,
            diff: content,
            diff_truncated: diff.truncated || truncated,
            diff_file_id,
            checks,
            preview_file_id,
        })
    }
}

async fn publish_preview(
    checkout: &Checkout,
    client: &AttachmentClient,
    run: &str,
    head: &str,
    value: &str,
) -> Result<Option<String>> {
    use std::path::{Component, Path};
    let path = Path::new(value);
    anyhow::ensure!(
        !value.is_empty()
            && !value.contains(['\\', '\0'])
            && path
                .components()
                .all(|part| matches!(part, Component::Normal(_))),
        "Invalid artifact path"
    );
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .context("Invalid artifact filename")?;
    let mime = match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("pdf") => "application/pdf",
        Some("json") => "application/json",
        Some("txt" | "log") => "text/plain",
        Some("md") => "text/markdown",
        Some("csv") => "text/csv",
        _ => anyhow::bail!("Unsupported artifact type"),
    };
    let Some(content) = checkout
        .artifact_blob(head, value, MAX_FILE_BYTES as usize)
        .await?
    else {
        return Ok(None);
    };
    client
        .upload_artifact(run, "preview", name, mime, content)
        .await
        .map(Some)
}

fn bounded(mut value: String, maximum: usize) -> (String, bool) {
    value.retain(|character| character != '\0');
    let truncated = value.len() > maximum;
    value.truncate(value.floor_char_boundary(maximum));
    (value, truncated)
}
