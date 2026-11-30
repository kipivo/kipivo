use super::{Checkout, GIT_OUTPUT_LIMIT, branch_head, git, git_output};
use crate::wire::{MergeError, valid_id, valid_sha};
use anyhow::{Context, Result, ensure};
use std::path::Path;

#[derive(Clone, Copy, Debug)]
pub(crate) struct MergeFailure {
    pub(crate) code: MergeError,
    pub(crate) message: &'static str,
}

impl MergeFailure {
    fn conflict(message: &'static str) -> Self {
        Self {
            code: MergeError::MergeConflict,
            message,
        }
    }
}

impl Checkout {
    pub(crate) async fn squash(
        &self,
        run_id: &str,
        head: &str,
        subject: &str,
        summary: &str,
    ) -> Result<String, MergeFailure> {
        self.squash_inner(run_id, head, subject, summary)
            .await
            .map_err(|error| {
                error
                    .downcast_ref::<MergeBlocked>()
                    .map_or(MergeFailure::conflict("Squash merge failed"), |blocked| {
                        blocked.0
                    })
            })
    }

    async fn squash_inner(
        &self,
        run_id: &str,
        head: &str,
        subject: &str,
        summary: &str,
    ) -> Result<String> {
        ensure!(valid_id(run_id) && valid_sha(head), "invalid merge request");
        let run_head = branch_head(&self.repo, &format!("refs/heads/{}", self.branch))
            .await
            .map_err(|_| {
                MergeBlocked(MergeFailure::conflict(
                    "Merge blocked: run branch is unavailable",
                ))
            })?;
        if run_head != head {
            return Err(MergeBlocked(MergeFailure::conflict(
                "Merge blocked: run branch changed since review",
            ))
            .into());
        }
        let receipt = format!("Kipivo-Run: {run_id} {head}");
        let existing = git(
            &self.repo,
            &[
                "log",
                "-1",
                "--format=%H",
                "--fixed-strings",
                &format!("--grep={receipt}"),
                &self.default_ref,
                "--",
            ],
        )
        .await?;
        if valid_sha(&existing) {
            return Ok(existing);
        }
        let branch = git(&self.repo, &["symbolic-ref", "-q", "HEAD"])
            .await
            .unwrap_or_default();
        if branch != self.default_ref {
            return Err(MergeBlocked(MergeFailure {
                code: MergeError::NotOnDefaultBranch,
                message: "Merge blocked: main checkout is not on the default branch",
            })
            .into());
        }
        let status = git_output(
            &self.repo,
            &[
                "status",
                "--porcelain",
                "--untracked-files=all",
                "--ignore-submodules=none",
            ],
            GIT_OUTPUT_LIMIT,
        )
        .await?;
        if !status.stdout.is_empty() || status.truncated || self.operation_in_progress().await? {
            return Err(MergeBlocked(MergeFailure {
                code: MergeError::CheckoutDirty,
                message: "Merge blocked: main checkout has changes or an operation in progress",
            })
            .into());
        }
        let original = self.default_head().await?;
        let result = async {
            git(
                &self.repo,
                &["merge", "--squash", "--no-overwrite-ignore", "--", head],
            )
            .await?;
            git(
                &self.repo,
                &[
                    "commit",
                    "--allow-empty",
                    "-m",
                    subject,
                    "-m",
                    summary,
                    "-m",
                    &receipt,
                ],
            )
            .await?;
            Ok(())
        }
        .await;
        if let Err(error) = result {
            // A failed squash can leave index conflicts but has no MERGE_HEAD to abort.
            git(&self.repo, &["reset", "--merge", &original])
                .await
                .context("could not restore the checkout after squash")?;
            return Err(error);
        }
        self.default_head().await
    }

    async fn operation_in_progress(&self) -> Result<bool> {
        let dir = git(&self.repo, &["rev-parse", "--absolute-git-dir"]).await?;
        let dir = Path::new(&dir);
        Ok([
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
        ]
        .iter()
        .any(|entry| dir.join(entry).exists()))
    }
}

#[derive(Debug)]
struct MergeBlocked(MergeFailure);
impl std::fmt::Display for MergeBlocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0.message)
    }
}
impl std::error::Error for MergeBlocked {}
