mod merge_strategies;

use super::*;
use crate::wire::{MergeError, MergeStrategy};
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
                kind: crate::state::ProjectKind::Git,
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
async fn checkpoints_restore_in_isolation_without_overwriting_either_checkout() -> Result<()> {
    let fixture = Fixture::new().await?;
    fixture.home.bind(PROJECT.into(), fixture.binding.clone())?;
    let checkout = fixture.checkout(PARENT).await?;
    let base = checkout.default_head().await?;
    checkout.add(&base, None).await?;
    fs::write(checkout.worktree.join("file.txt"), "reviewed\n")?;
    let head = checkout.snapshot("reviewed").await?;
    checkout.save_checkpoint(PARENT, &head).await?;
    checkout.remove().await?;
    assert!(!checkout.worktree.exists());
    assert_eq!(
        commit_sha(&checkout.repo, &format!("refs/kipivo/checkpoints/{PARENT}")).await?,
        head
    );
    assert_eq!(
        branch_head(&checkout.repo, &format!("refs/heads/{}", checkout.branch)).await?,
        head
    );
    assert_eq!(
        restore_checkpoint(&fixture.home, PARENT, &base).await,
        Err(crate::wire::CheckpointError::CheckpointInvalid)
    );
    let branch = restore_checkpoint(&fixture.home, PARENT, &head)
        .await
        .unwrap();
    assert_eq!(commit_sha(&checkout.repo, "HEAD").await?, base);
    assert_eq!(checkout.default_head().await?, base);
    assert_eq!(
        git(&checkout.repo, &["symbolic-ref", "HEAD"]).await?,
        "refs/heads/main"
    );
    assert_eq!(
        fs::read_to_string(checkout.repo.join("file.txt"))?,
        "original\n"
    );
    let restored = checkout
        .worktree
        .with_file_name(format!("restore-{PARENT}-{}", &head[..12]));
    assert_eq!(fs::read_to_string(restored.join("file.txt"))?, "reviewed\n");
    fs::write(restored.join("scratch.txt"), "keep")?;
    assert_eq!(
        restore_checkpoint(&fixture.home, PARENT, &head)
            .await
            .unwrap(),
        branch
    );
    assert_eq!(fs::read_to_string(restored.join("scratch.txt"))?, "keep");
    Ok(())
}

#[tokio::test]
async fn child_diff_includes_parent_edits_and_squash_is_idempotent() -> Result<()> {
    let fixture = Fixture::new().await?;
    let parent = fixture.checkout(PARENT).await?;
    let base = parent.default_head().await?;
    parent.add(&base, None).await?;
    assert!(
        parent
            .diff(&base, &base, 2 * 1024 * 1024)
            .await?
            .stdout
            .is_empty()
    );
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
    let diff = String::from_utf8(
        child
            .diff(&child.diff_base(&head).await?, &head, 2 * 1024 * 1024)
            .await?
            .stdout,
    )?;
    assert!(diff.contains("+parent\n") && diff.contains("+feedback\n"));
    assert_eq!(
        child
            .merge(CHILD, &base, "Title", "Summary", MergeStrategy::Squash)
            .await
            .map_err(|failure| failure.code),
        Err(MergeError::MergeConflict)
    );
    let merged = child
        .merge(CHILD, &head, "Title", "Summary", MergeStrategy::Squash)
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
            .merge(CHILD, &head, "Title", "Summary", MergeStrategy::Squash)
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
    let attempt = || async {
        checkout
            .merge(PARENT, &head, "Title", "Summary", MergeStrategy::Squash)
            .await
            .map_err(|failure| failure.code)
    };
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

#[tokio::test]
async fn opens_only_bound_run_branches_in_local_worktrees() -> Result<()> {
    let fixture = Fixture::new().await?;
    assert!(
        local_run_worktree(&fixture.home, PROJECT, PARENT, None)
            .await
            .is_err()
    );
    fixture.home.bind(PROJECT.into(), fixture.binding.clone())?;
    let checkout = fixture.checkout(PARENT).await?;
    let base = checkout.default_head().await?;
    checkout.add(&base, None).await?;
    for invalid in ["/tmp", "../main", "main", "kipivo/restore/../../outside"] {
        assert!(
            local_run_worktree(&fixture.home, PROJECT, PARENT, Some(invalid))
                .await
                .is_err()
        );
    }
    assert!(
        local_run_worktree(&fixture.home, "../other", PARENT, None)
            .await
            .is_err()
    );
    assert_eq!(
        local_run_worktree(&fixture.home, PROJECT, PARENT, None).await?,
        checkout.worktree
    );
    checkout.remove().await?;
    let reopened =
        local_run_worktree(&fixture.home, PROJECT, PARENT, Some(&checkout.branch)).await?;
    assert_ne!(reopened, checkout.repo);
    assert_eq!(commit_sha(&reopened, "HEAD").await?, base);
    assert_eq!(
        git(&checkout.repo, &["symbolic-ref", "HEAD"]).await?,
        "refs/heads/main"
    );
    assert_eq!(checkout.default_head().await?, base);
    Ok(())
}
