mod outcome;
mod preview;

pub(crate) use outcome::Outcome;
use outcome::RunEvidence;

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::json;
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Duration};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::approvals::PermissionPort;
use crate::attachments::{AttachmentClient, MAX_FILE_BYTES};
use crate::executor::{AgentExecutor, Task};
use crate::git::Checkout;
use crate::process::{self, ProcessError};
use crate::spool::Events;
use crate::wire::{CheckTiming, ExecutionError, ExecutionTimings, MAX_ARTIFACT_BYTES};

pub(crate) const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(120);
const CHECK_OUTPUT: usize = 4 * 1024;

#[derive(Default)]
struct Progress {
    worktree_ms: Option<u32>,
    executor_ms: Option<u32>,
    before_worktree: Option<preview::PreviewWorktree>,
}

pub(crate) fn duration_ms(start: Instant) -> u32 {
    start.elapsed().as_millis().min(i32::MAX as u128) as u32
}

#[derive(Deserialize, Default)]
struct Checks {
    #[serde(default)]
    checks: BTreeMap<String, String>,
    artifact: Option<String>,
    #[serde(skip)]
    isolation_program: Option<PathBuf>,
    preview: Option<toml::Value>,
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
        let deadline = Instant::now() + RUN_TIMEOUT;
        let mut progress = Progress::default();
        let terminal = self.events.terminal.clone();
        let run_id = self.run_id.clone();
        let transport = self.file_transport.clone();

        let mut outcome =
            match tokio::time::timeout_at(deadline, self.execute(&cancel, deadline, &mut progress))
                .await
            {
                Ok(Ok(outcome)) => outcome,
                Ok(Err(error)) => {
                    Outcome::failed(ExecutionError::ExecutorFailed, format!("{error:#}"))
                }
                Err(_) => Outcome::failed(ExecutionError::Timeout, "Run timed out".into()),
            };
        if let Some(worktree) = progress.before_worktree {
            worktree.cleanup().await;
        }
        let raw = terminal
            .finish(&run_id, transport.as_ref(), deadline, &cancel)
            .await;
        if let Outcome::Ready { evidence, .. } | Outcome::Failed { evidence, .. } = &mut outcome {
            evidence.timings.worktree_ms = progress.worktree_ms;
            evidence.timings.executor_ms = progress.executor_ms;
            evidence.raw = raw;
        }
        outcome
    }

    async fn execute(
        mut self,
        cancel: &CancellationToken,
        deadline: Instant,
        progress: &mut Progress,
    ) -> Result<Outcome> {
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
        let worktree_start = Instant::now();
        let prepared = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(Outcome::Cancelled),
            checks = self.prepare() => checks,
        };
        progress.worktree_ms = Some(duration_ms(worktree_start));
        let mut checks = prepared?;
        checks.isolation_program = self.task.isolation_program.clone();
        if let Some(program) = &checks.isolation_program {
            crate::executor::codex_isolation::verify(program, &self.checkout.worktree).await?;
            // Export only the normal checks and Diff for unattended runs.
            checks.artifact = None;
        }
        let preview_config = checks
            .preview
            .take()
            .filter(|_| checks.isolation_program.is_none());
        self.events.emit(
            "executor.started",
            json!({"executor": self.executor.name()}),
        )?;
        let executor_start = Instant::now();
        let executed = self
            .executor
            .run(
                self.task,
                self.events.clone(),
                self.permissions,
                cancel.clone(),
            )
            .await;
        progress.executor_ms = Some(duration_ms(executor_start));
        let summary = match executed {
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
        let mut outcome = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Ok(Outcome::Cancelled),
            result = Self::finalize(&self.checkout, &self.events, summary, checks, cancel, self.file_transport.as_ref(), &self.run_id) => result?,
        };
        if let (Outcome::Ready { evidence, .. }, Some(config), Some(client)) =
            (&mut outcome, preview_config, self.file_transport.as_ref())
            && let Ok(config) = config.try_into::<preview::PreviewConfig>()
        {
            let worktree = progress
                .before_worktree
                .insert(preview::PreviewWorktree::new(
                    &self.checkout.repo,
                    &self.checkout.worktree,
                ));
            let budget = deadline
                .saturating_duration_since(Instant::now())
                .saturating_sub(Duration::from_secs(5))
                .min(Duration::from_secs(5 * 60));
            if !budget.is_zero() {
                evidence.visual = tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Ok(Outcome::Cancelled),
                    result = tokio::time::timeout(budget, config.capture(
                        worktree, &self.base_sha, &self.checkout.worktree, client, &self.run_id, cancel,
                    )) => result.ok().and_then(Result::ok).flatten(),
                };
            }
        }
        Ok(outcome)
    }

    async fn prepare(&self) -> Result<Checks> {
        // The base is a trusted default-branch commit even when a child starts at the parent's head.
        let config = self.checkout.checks_config(&self.base_sha).await?;
        let checks: Checks =
            toml::from_str(&config).map_err(|_| anyhow::anyhow!("invalid .kipivo.toml"))?;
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
        let mut timings = Vec::new();
        for (name, script) in checks.checks {
            events.emit("check.started", json!({"name": name}))?;
            let (command, _sandbox_home) = if let Some(program) = &checks.isolation_program {
                let (command, home) = crate::executor::codex_isolation::check_command(
                    program,
                    &checkout.worktree,
                    "/bin/sh",
                    &["-c", &script],
                )?;
                (command, Some(home))
            } else {
                let mut command = process::command("/bin/sh", &checkout.worktree);
                command.args(["-c", &script]);
                (command, None)
            };
            let started = Instant::now();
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
            let timing_name: String = name
                .chars()
                .scan(200, |remaining, ch| {
                    *remaining = usize::checked_sub(*remaining, ch.len_utf16())?;
                    Some(ch)
                })
                .filter(|ch| *ch != '\0')
                .collect();
            if !timing_name.is_empty() {
                timings.push(CheckTiming {
                    name: timing_name,
                    duration_ms: duration_ms(started),
                    ok: result["status"] == "passed",
                });
            }
            results.push(result);
        }
        let capture = if transport.is_some() {
            MAX_FILE_BYTES as usize
        } else {
            MAX_ARTIFACT_BYTES
        };
        let base = checkout.diff_base(&head).await?;
        let diff = checkout.diff(&base, &head, capture).await?;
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
        let changed_files = checkout.changed_files(&base, &head).await;
        Ok(Outcome::Ready {
            checkpoint_sha: Some(head.clone()),
            head,
            summary,
            diff: content,
            diff_truncated: diff.truncated || truncated,
            diff_file_id,
            checks,
            preview_file_id,
            evidence: RunEvidence {
                changed_files,
                timings: ExecutionTimings {
                    checks: (!timings.is_empty()).then_some(timings),
                    ..ExecutionTimings::default()
                },
                ..RunEvidence::default()
            },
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
