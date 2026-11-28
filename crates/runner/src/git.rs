use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use crate::process::{self, Output};
use crate::state::{Binding, Home};
use crate::wire::{MAX_ARTIFACT_BYTES, MergeError, valid_id, valid_sha};

const GIT_TIMEOUT: Duration = Duration::from_secs(20);
const GIT_OUTPUT_LIMIT: usize = 64 * 1024;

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

async fn root(path: &Path) -> Result<PathBuf> {
    Ok(PathBuf::from(git(path, &["rev-parse", "--show-toplevel"]).await?).canonicalize()?)
}

pub async fn inspect_repository(path: &Path) -> Result<Repository> {
    let path = root(path).await?;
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
            root(&repo).await? == repo,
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

    pub(crate) async fn diff(&self, head: &str) -> Result<Output> {
        ensure!(valid_sha(head), "invalid head commit");
        let base = git(&self.repo, &["merge-base", &self.default_ref, head]).await?;
        git_output(
            &self.repo,
            &[
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--no-relative",
                "--binary",
                &base,
                head,
                "--",
            ],
            MAX_ARTIFACT_BYTES,
        )
        .await
    }

    pub(crate) async fn squash(
        &self,
        run_id: &str,
        head: &str,
        subject: &str,
        summary: &str,
    ) -> Result<String, MergeError> {
        self.squash_inner(run_id, head, subject, summary)
            .await
            .map_err(|error| {
                error
                    .downcast_ref::<MergeBlocked>()
                    .map_or(MergeError::MergeConflict, |blocked| blocked.0)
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
        ensure!(
            branch_head(&self.repo, &format!("refs/heads/{}", self.branch)).await? == head,
            "run branch changed since review"
        );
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
            return Err(MergeBlocked(MergeError::NotOnDefaultBranch).into());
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
            return Err(MergeBlocked(MergeError::CheckoutDirty).into());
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
struct MergeBlocked(MergeError);
impl std::fmt::Display for MergeBlocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0)
    }
}
impl std::error::Error for MergeBlocked {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const PROJECT: &str = "018f47ca-d1b0-7ec0-81a2-222222222222";
    const PARENT: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";
    const CHILD: &str = "018f47ca-d1b0-7ec0-81a2-333333333333";
    const REMOTE: &str = "https://example.test/project.git";
    const CONFIG: &str = "[checks]\nverify = 'true'";

    struct Fixture {
        _temp: tempfile::TempDir,
        home: Home,
        binding: Binding,
    }

    impl Fixture {
        async fn new() -> Result<Self> {
            let temp = tempfile::tempdir()?;
            let home = Home::new(temp.path().join("home"))?;
            let repo = temp.path().join("repo");
            fs::create_dir(&repo)?;
            git(&repo, &["init", "-b", "main"]).await?;
            git(&repo, &["config", "user.name", "Kipivo Test"]).await?;
            git(&repo, &["config", "user.email", "kipivo@example.test"]).await?;
            git(&repo, &["remote", "add", "origin", REMOTE]).await?;
            fs::write(repo.join("file.txt"), "original\n")?;
            fs::write(repo.join(".kipivo.toml"), CONFIG)?;
            git(&repo, &["add", "."]).await?;
            git(&repo, &["commit", "-m", "Initial"]).await?;
            Ok(Self {
                _temp: temp,
                home,
                binding: Binding {
                    local_path: repo,
                    repo_url: REMOTE.into(),
                    default_branch: "main".into(),
                },
            })
        }

        async fn checkout(&self, run: &str) -> Result<Checkout> {
            Checkout::resolve(&self.home, &self.binding, PROJECT, run).await
        }
    }

    #[tokio::test]
    async fn child_diff_includes_parent_edits_and_squash_is_idempotent() -> Result<()> {
        let fixture = Fixture::new().await?;
        let parent = fixture.checkout(PARENT).await?;
        let base = parent.default_head().await?;
        parent.add(&base, None).await?;
        assert_eq!(parent.diff(&base).await?.stdout, "");
        fs::write(parent.worktree.join("file.txt"), "parent\n")?;
        fs::write(
            parent.worktree.join(".kipivo.toml"),
            "[checks]\nverify = 'false'",
        )?;
        let parent_head = parent.snapshot("parent edits").await?;
        parent.remove().await?;
        assert!(valid_sha(
            &branch_head(&parent.repo, &format!("refs/heads/{}", parent.branch)).await?
        ));
        let child = fixture.checkout(CHILD).await?;
        child.add(&base, Some(&parent_head)).await?;
        assert_eq!(child.checks_config(&base).await?, CONFIG);
        assert_eq!(
            fs::read_to_string(child.worktree.join("file.txt"))?,
            "parent\n"
        );
        fs::write(child.worktree.join("follow-up.txt"), "feedback\n")?;
        let head = child.snapshot("child edits").await?;
        let diff = child.diff(&head).await?.stdout;
        assert!(diff.contains("+parent\n") && diff.contains("+feedback\n"));
        assert_eq!(
            child.squash(CHILD, &base, "Title", "Summary").await,
            Err(MergeError::MergeConflict)
        );
        let merged = child
            .squash(CHILD, &head, "Title", "Summary")
            .await
            .unwrap();
        assert_eq!(
            git(&child.repo, &["rev-list", "--parents", "-1", "HEAD"]).await?,
            format!("{merged} {base}")
        );
        assert_eq!(
            git(&child.repo, &["log", "-1", "--format=%s"]).await?,
            "Title"
        );
        assert_eq!(
            child
                .squash(CHILD, &head, "Title", "Summary")
                .await
                .unwrap(),
            merged
        );
        child.remove().await?;
        assert!(!child.worktree.exists());
        Ok(())
    }

    #[tokio::test]
    async fn preserves_checkout_on_dirty_wrong_branch_and_conflict() -> Result<()> {
        let fixture = Fixture::new().await?;
        let checkout = fixture.checkout(PARENT).await?;
        let base = checkout.default_head().await?;
        checkout.add(&base, None).await?;
        fs::write(checkout.worktree.join("file.txt"), "proposed\n")?;
        let head = checkout.snapshot("proposed").await?;
        let attempt = || checkout.squash(PARENT, &head, "Title", "Summary");
        fs::write(checkout.repo.join("untracked.txt"), "user edits\n")?;
        assert_eq!(attempt().await, Err(MergeError::CheckoutDirty));
        assert_eq!(
            fs::read_to_string(checkout.repo.join("untracked.txt"))?,
            "user edits\n"
        );
        fs::remove_file(checkout.repo.join("untracked.txt"))?;
        git(&checkout.repo, &["switch", "-c", "different"]).await?;
        assert_eq!(attempt().await, Err(MergeError::NotOnDefaultBranch));
        assert_eq!(
            git(&checkout.repo, &["symbolic-ref", "--short", "HEAD"]).await?,
            "different"
        );
        git(&checkout.repo, &["switch", "main"]).await?;
        fs::write(checkout.repo.join("file.txt"), "user commit\n")?;
        git(&checkout.repo, &["commit", "-am", "User commit"]).await?;
        let original = checkout.default_head().await?;
        assert_eq!(attempt().await, Err(MergeError::MergeConflict));
        assert_eq!(checkout.default_head().await?, original);
        assert_eq!(git(&checkout.repo, &["status", "--porcelain"]).await?, "");
        assert_eq!(
            fs::read_to_string(checkout.repo.join("file.txt"))?,
            "user commit\n"
        );
        let git_dir = git(&checkout.repo, &["rev-parse", "--absolute-git-dir"]).await?;
        assert!(!Path::new(&git_dir).join("SQUASH_MSG").exists());
        git(
            &checkout.repo,
            &[
                "remote",
                "set-url",
                "origin",
                "https://example.test/changed.git",
            ],
        )
        .await?;
        assert!(fixture.checkout(CHILD).await.is_err());
        Ok(())
    }
}
