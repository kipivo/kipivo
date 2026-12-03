mod checkpoints;
mod merge;
mod open_worktree;
mod scan;
mod worktrees;
pub use open_worktree::local_run_worktree;
pub use scan::{RepositoryCandidate, scan_local_repositories, scan_repositories_to_depth};
pub use worktrees::{list_worktrees, prune_worktrees};
#[cfg(test)]
mod tests;

use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use crate::process::{self, Output};
use crate::state::{Binding, Home};
use crate::wire::valid_sha;

pub(crate) use checkpoints::restore_checkpoint;

const GIT_TIMEOUT: Duration = Duration::from_secs(20);
pub(crate) const GIT_OUTPUT_LIMIT: usize = 64 * 1024;

pub struct Repository {
    pub path: PathBuf,
    pub repo_url: String,
    pub default_branch: String,
}

pub(crate) struct Checkout {
    pub(crate) repo: PathBuf,
    pub(crate) worktree: PathBuf,
    pub(crate) default_ref: String,
    pub(crate) branch: String,
}

fn git_command(path: &Path, args: &[&str]) -> tokio::process::Command {
    let mut command = process::command("git", path);
    command
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "submodule.recurse=false",
            "-c",
            "rerere.enabled=false",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    command
}

async fn git_output(path: &Path, args: &[&str], limit: usize) -> Result<Output> {
    process::complete(
        process::run(
            git_command(path, args),
            None,
            limit,
            GIT_TIMEOUT,
            &CancellationToken::new(),
        )
        .await,
    )
    .with_context(|| format!("git {}", args.first().copied().unwrap_or_default()))
}

async fn git(path: &Path, args: &[&str]) -> Result<String> {
    let output = git_output(path, args, GIT_OUTPUT_LIMIT).await?;
    ensure!(!output.truncated, "Git output exceeded its limit");
    Ok(output.stdout.trim_end_matches(['\r', '\n']).into())
}

pub(crate) async fn add_detached_worktree(repo: &Path, path: &Path, sha: &str) -> Result<()> {
    ensure!(valid_sha(sha), "invalid worktree commit");
    let parent = path.parent().context("missing worktree directory")?;
    ensure!(parent.canonicalize()? == parent, "worktree parent changed");
    let path = path.to_str().context("worktree path is not UTF-8")?;
    git(repo, &["worktree", "add", "--detach", "--", path, sha]).await?;
    Ok(())
}

pub(crate) async fn remove_detached_worktree(repo: &Path, path: &Path) -> Result<()> {
    let path = path.to_str().context("worktree path is not UTF-8")?;
    git(repo, &["worktree", "remove", "--force", "--", path]).await?;
    Ok(())
}

use repository_root as root;

pub async fn repository_root(path: &Path) -> Result<PathBuf> {
    Ok(PathBuf::from(git(path, &["rev-parse", "--show-toplevel"]).await?).canonicalize()?)
}

pub async fn inspect_repository(path: &Path) -> Result<Repository> {
    let path = repository_root(path).await?;
    let repo_url = git(&path, &["remote", "get-url", "origin"]).await?;
    let default_branch = match git(&path, &["symbolic-ref", "refs/remotes/origin/HEAD"]).await {
        Ok(reference) => reference
            .strip_prefix("refs/remotes/origin/")
            .context("invalid origin/HEAD")?
            .into(),
        Err(_) => git(&path, &["symbolic-ref", "--short", "HEAD"]).await?,
    };
    branch_head(&path, &format!("refs/heads/{default_branch}")).await?;
    Ok(Repository {
        path,
        repo_url,
        default_branch,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RepositoryHealth {
    Verified,
    PathUnavailable,
    InvalidRepository,
    MissingOrigin,
    OriginMismatch,
}

pub async fn inspect_binding(binding: &Binding) -> RepositoryHealth {
    use RepositoryHealth::*;
    if binding.kind == crate::state::ProjectKind::Directory {
        return match crate::directory::verify_directory_binding(binding) {
            Ok(_) => Verified,
            Err(_) => PathUnavailable,
        };
    }
    let Ok(repo) = binding.local_path.canonicalize() else {
        return PathUnavailable;
    };
    if !repo.is_dir() {
        return PathUnavailable;
    }
    if !repository_root(&repo).await.is_ok_and(|root| root == repo) {
        return InvalidRepository;
    }
    match git(&repo, &["remote", "get-url", "origin"]).await {
        Ok(url) if url == binding.repo_url => Verified,
        Ok(_) => OriginMismatch,
        Err(_) => MissingOrigin,
    }
}

pub(crate) fn run_branch(run_id: &str) -> String {
    format!("kipivo/{run_id}")
}

async fn branch_head(path: &Path, reference: &str) -> Result<String> {
    git(path, &["check-ref-format", reference]).await?;
    commit_sha(path, reference).await
}

async fn commit_sha(path: &Path, revision: &str) -> Result<String> {
    let object = format!("{revision}^{{commit}}");
    let sha = git(
        path,
        &["rev-parse", "--verify", "--end-of-options", &object],
    )
    .await?;
    ensure!(valid_sha(&sha), "invalid Git commit SHA");
    Ok(sha)
}

impl Checkout {
    pub(crate) async fn resolve(
        home: &Home,
        binding: &Binding,
        project_id: &str,
        run_id: &str,
    ) -> Result<Self> {
        let repo = binding.local_path.canonicalize()?;
        ensure!(
            repository_root(&repo).await? == repo,
            "binding must point to a repository root"
        );
        ensure!(
            git(&repo, &["remote", "get-url", "origin"]).await? == binding.repo_url,
            "origin does not match the linked repository"
        );
        let worktree = home.worktree(project_id, run_id).await?;
        ensure!(
            !worktree.starts_with(&repo) && !repo.starts_with(&worktree),
            "repository and worktree paths overlap"
        );
        let default_ref = format!("refs/heads/{}", binding.default_branch);
        git(&repo, &["check-ref-format", &default_ref]).await?;
        Ok(Self {
            repo,
            worktree,
            default_ref,
            branch: run_branch(run_id),
        })
    }

    pub(crate) async fn default_head(&self) -> Result<String> {
        branch_head(&self.repo, &self.default_ref).await
    }

    pub(crate) async fn add(&self, base_sha: &str, parent_head: Option<&str>) -> Result<()> {
        let start = if let Some(parent) = parent_head {
            ensure!(valid_sha(parent), "invalid parent commit");
            commit_sha(&self.repo, parent).await?
        } else {
            base_sha.into()
        };
        ensure!(
            self.worktree
                .symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
            "worktree path already exists"
        );
        git(
            &self.repo,
            &[
                "worktree",
                "add",
                "-b",
                &self.branch,
                "--",
                self.worktree_path()?,
                &start,
            ],
        )
        .await?;
        Ok(())
    }

    fn worktree_path(&self) -> Result<&str> {
        self.worktree.to_str().context("worktree path is not UTF-8")
    }

    pub(crate) async fn remove(&self) -> Result<()> {
        match self.worktree.symlink_metadata() {
            Ok(metadata) => ensure!(
                metadata.is_dir() && !metadata.is_symlink(),
                "invalid worktree directory"
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        }
        git(
            &self.repo,
            &["worktree", "remove", "--force", "--", self.worktree_path()?],
        )
        .await?;
        Ok(())
    }

    pub(crate) async fn checks_config(&self, base_sha: &str) -> Result<String> {
        ensure!(valid_sha(base_sha), "invalid base commit");
        let entries = git(&self.repo, &["ls-tree", base_sha, "--", ".kipivo.toml"]).await?;
        if entries.is_empty() {
            return Ok(String::new());
        }
        ensure!(
            entries.starts_with("100644 blob ") || entries.starts_with("100755 blob "),
            "check configuration must be a regular file"
        );
        git(&self.repo, &["show", &format!("{base_sha}:.kipivo.toml")]).await
    }

    pub(crate) async fn snapshot(&self, summary: &str) -> Result<String> {
        let reference = format!("refs/heads/{}", self.branch);
        ensure!(
            git(&self.worktree, &["symbolic-ref", "HEAD"]).await? == reference,
            "executor changed the run branch"
        );
        git(&self.worktree, &["add", "-A"]).await?;
        if !git(
            &self.worktree,
            &["status", "--porcelain", "--untracked-files=all"],
        )
        .await?
        .is_empty()
        {
            git(&self.worktree, &["commit", "-m", summary]).await?;
        }
        branch_head(&self.repo, &reference).await
    }

    pub(crate) async fn diff_base(&self, head: &str) -> Result<String> {
        ensure!(valid_sha(head), "invalid head commit");
        git(&self.repo, &["merge-base", &self.default_ref, head]).await
    }

    pub(crate) async fn diff(
        &self,
        base: &str,
        head: &str,
        limit: usize,
    ) -> Result<Output<Vec<u8>>> {
        ensure!(valid_sha(base) && valid_sha(head), "invalid diff commit");
        self.git_bytes(
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--binary",
                base,
                head,
                "--",
            ],
            limit,
        )
        .await
    }

    pub(crate) async fn changed_files(&self, base: &str, head: &str) -> Option<Vec<String>> {
        if !valid_sha(base) || !valid_sha(head) {
            return None;
        }
        let output = self
            .git_bytes(
                &[
                    "diff",
                    "--name-only",
                    "-z",
                    "--no-renames",
                    base,
                    head,
                    "--",
                ],
                262_144,
            )
            .await
            .ok()?;
        if output.stdout_truncated {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        let paths = if text.is_empty() {
            Vec::new()
        } else {
            text.strip_suffix('\0')?
                .split('\0')
                .map(str::to_owned)
                .collect()
        };
        crate::wire::valid_changed_files(&paths).then_some(paths)
    }

    pub(crate) async fn artifact_blob(
        &self,
        head: &str,
        path: &str,
        limit: usize,
    ) -> Result<Option<Vec<u8>>> {
        ensure!(valid_sha(head), "Invalid artifact commit");
        let tree = git(
            &self.worktree,
            &[
                "--literal-pathspecs",
                "ls-tree",
                "--full-tree",
                head,
                "--",
                path,
            ],
        )
        .await?;
        let Some((metadata, _)) = tree.split_once('\t') else {
            return Ok(None);
        };
        let Some(hash) = metadata
            .strip_prefix("100644 blob ")
            .or_else(|| metadata.strip_prefix("100755 blob "))
        else {
            return Ok(None);
        };
        ensure!(valid_sha(hash), "Invalid artifact object");
        let blob = self.git_bytes(&["cat-file", "blob", hash], limit).await?;
        Ok((!blob.truncated && !blob.stdout.is_empty()).then_some(blob.stdout))
    }

    async fn git_bytes(&self, args: &[&str], limit: usize) -> Result<Output<Vec<u8>>> {
        process::complete(
            process::run_bytes(
                git_command(&self.worktree, args),
                None,
                limit,
                GIT_TIMEOUT,
                &CancellationToken::new(),
            )
            .await,
        )
    }
}
