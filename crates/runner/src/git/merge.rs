use super::{Checkout, GIT_OUTPUT_LIMIT, branch_head, commit_sha, git, git_output};
use crate::wire::{MergeError, MergeStrategy, valid_id, valid_sha};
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
    pub(crate) async fn merge(
        &self,
        run_id: &str,
        head: &str,
        subject: &str,
        summary: &str,
        strategy: MergeStrategy,
    ) -> Result<String, MergeFailure> {
        self.merge_inner(run_id, head, subject, summary, strategy)
            .await
            .map_err(|error| {
                error
                    .downcast_ref::<MergeBlocked>()
                    .map_or(MergeFailure::conflict("Merge failed"), |blocked| blocked.0)
            })
    }

    async fn merge_inner(
        &self,
        run_id: &str,
        head: &str,
        subject: &str,
        summary: &str,
        strategy: MergeStrategy,
    ) -> Result<String> {
        ensure!(valid_id(run_id) && valid_sha(head), "invalid merge request");
        self.verify_reviewed_head(head).await?;
        let original = self.default_head().await?;
        let name = match strategy {
            MergeStrategy::Squash => "squash",
            MergeStrategy::Rebase => "rebase",
            MergeStrategy::Merge => "merge",
        };
        let receipt_ref = format!("refs/kipivo/merges/{run_id}/{head}/{name}");
        if let Ok(previous) = commit_sha(&self.repo, &receipt_ref).await
            && git(&self.repo, &["merge-base", &original, &previous])
                .await
                .is_ok_and(|base| base == previous)
        {
            return Ok(previous);
        }

        let receipt = format!("Kipivo-Run: {run_id} {head}");
        if strategy == MergeStrategy::Squash {
            // Recover a squash completed by a Runner that predates merge receipt refs.
            let existing = git(
                &self.repo,
                &[
                    "log",
                    "-1",
                    "--first-parent",
                    "--format=%H",
                    &format!("--grep=^{receipt}$"),
                    &original,
                    "--",
                ],
            )
            .await?;
            if valid_sha(&existing) {
                return Ok(existing);
            }
        }

        self.verify_merge_checkout(&original).await?;
        let message = format!("{subject}\n\n{summary}\n\n{receipt}");
        let candidate = self
            .prepare_merge(&original, head, &message, strategy)
            .await?;
        self.verify_reviewed_head(head).await?;
        self.verify_merge_checkout(&original).await?;
        // Save the candidate before applying it so a restart can identify the exact
        // result by ancestry, even for rebases that preserve original commit messages.
        git(&self.repo, &["update-ref", &receipt_ref, &candidate]).await?;
        if candidate != original {
            git(
                &self.repo,
                &[
                    "merge",
                    "--ff-only",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "--",
                    &candidate,
                ],
            )
            .await?;
        }
        Ok(candidate)
    }

    async fn prepare_merge(
        &self,
        original: &str,
        head: &str,
        message: &str,
        strategy: MergeStrategy,
    ) -> Result<String> {
        let path = self
            .worktree
            .with_file_name(format!("merge-{}", uuid::Uuid::now_v7()));
        let path = path.to_str().context("merge worktree path is not UTF-8")?;
        let start = if strategy == MergeStrategy::Rebase {
            head
        } else {
            original
        };
        git(
            &self.repo,
            &["worktree", "add", "--detach", "--", path, start],
        )
        .await?;
        let scratch = Path::new(path);
        let candidate = async {
            match strategy {
                MergeStrategy::Squash => {
                    git(
                        scratch,
                        &[
                            "merge",
                            "--squash",
                            "--no-autostash",
                            "--no-overwrite-ignore",
                            "--",
                            head,
                        ],
                    )
                    .await?;
                    git(scratch, &["commit", "--allow-empty", "-m", message]).await?;
                }
                MergeStrategy::Merge => {
                    git(
                        scratch,
                        &[
                            "merge",
                            "--no-ff",
                            "--no-edit",
                            "--no-autostash",
                            "--no-overwrite-ignore",
                            "-m",
                            message,
                            "--",
                            head,
                        ],
                    )
                    .await?;
                }
                MergeStrategy::Rebase => self.rebase_reviewed(scratch, original, head).await?,
            }
            commit_sha(scratch, "HEAD").await
        }
        .await;
        // Removing the detached worktree also discards any conflicted index or
        // in-progress merge/rebase state. It is independent of the primary checkout.
        let removal = git(&self.repo, &["worktree", "remove", "--force", "--", path]).await;
        let candidate = candidate?;
        removal.context("could not remove the merge worktree")?;
        Ok(candidate)
    }

    async fn rebase_reviewed(&self, scratch: &Path, original: &str, head: &str) -> Result<()> {
        let base = git(&self.repo, &["merge-base", original, head]).await?;
        if base == original {
            return Ok(());
        }

        let range = format!("{base}..{head}");
        let contains_merges = !git(scratch, &["rev-list", "--merges", "-1", &range])
            .await?
            .is_empty();
        let expected_tree = if contains_merges {
            // Git can drop manual conflict resolutions when it recreates merge commits.
            // Compare with the reviewed snapshot applied as a single three-way merge.
            git(scratch, &["switch", "--detach", original]).await?;
            git(
                scratch,
                &[
                    "merge",
                    "--squash",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "--",
                    head,
                ],
            )
            .await?;
            let tree = git(scratch, &["write-tree"]).await?;
            git(scratch, &["reset", "--hard", head]).await?;
            Some(tree)
        } else {
            None
        };

        git(
            scratch,
            &[
                "-c",
                "rebase.updateRefs=false",
                "rebase",
                "--no-autosquash",
                "--no-autostash",
                "--rebase-merges",
                "--onto",
                original,
                &base,
            ],
        )
        .await?;
        if let Some(tree) = expected_tree
            && git(scratch, &["rev-parse", "HEAD^{tree}"]).await? != tree
        {
            return Err(MergeBlocked(MergeFailure::conflict(
                "Merge blocked: rebase would change the reviewed result",
            ))
            .into());
        }
        Ok(())
    }

    async fn verify_reviewed_head(&self, head: &str) -> Result<()> {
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
        Ok(())
    }

    async fn verify_merge_checkout(&self, original: &str) -> Result<()> {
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
        if self.default_head().await? != original {
            return Err(MergeBlocked(MergeFailure::conflict(
                "Merge blocked: default branch changed during merge",
            ))
            .into());
        }
        Ok(())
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
