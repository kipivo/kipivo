use super::*;

#[tokio::test]
async fn all_merge_strategies_apply_the_reviewed_change_and_replay_the_same_receipt() -> Result<()>
{
    for strategy in [
        MergeStrategy::Squash,
        MergeStrategy::Rebase,
        MergeStrategy::Merge,
    ] {
        let fixture = Fixture::new().await?;
        let checkout = fixture.checkout(PARENT).await?;
        let base = checkout.default_head().await?;
        checkout.add(&base, None).await?;
        fs::write(checkout.worktree.join("run.txt"), "first change")?;
        let first = checkout.snapshot("First run commit").await?;
        fs::write(checkout.worktree.join("run.txt"), "reviewed change")?;
        let head = checkout.snapshot("Second run commit").await?;
        git(&checkout.repo, &["branch", "saved-run", &first]).await?;
        git(&checkout.repo, &["config", "rebase.updateRefs", "true"]).await?;
        fs::write(checkout.repo.join("file.txt"), "local change")?;
        git(&checkout.repo, &["commit", "-am", "Local commit"]).await?;
        let original = checkout.default_head().await?;

        let merged = checkout
            .merge(PARENT, &head, "Delivery", "Reviewed", strategy)
            .await
            .unwrap();
        assert_eq!(checkout.default_head().await?, merged);
        assert_eq!(
            fs::read_to_string(checkout.repo.join("file.txt"))?,
            "local change"
        );
        assert_eq!(
            fs::read_to_string(checkout.repo.join("run.txt"))?,
            "reviewed change"
        );
        assert_eq!(
            branch_head(&checkout.repo, &format!("refs/heads/{}", checkout.branch)).await?,
            head
        );
        assert_eq!(
            branch_head(&checkout.repo, "refs/heads/saved-run").await?,
            first
        );
        assert_eq!(
            git(&checkout.repo, &["worktree", "list", "--porcelain"])
                .await?
                .lines()
                .filter(|line| line.starts_with("worktree "))
                .count(),
            2
        );

        let parents = git(&checkout.repo, &["show", "-s", "--format=%P", &merged]).await?;
        match strategy {
            MergeStrategy::Squash => {
                assert_eq!(parents, original);
                assert_eq!(
                    git(&checkout.repo, &["show", "-s", "--format=%s", &merged]).await?,
                    "Delivery"
                );
            }
            MergeStrategy::Merge => assert_eq!(parents, format!("{original} {head}")),
            MergeStrategy::Rebase => {
                assert_ne!(merged, head);
                assert_eq!(parents.split_whitespace().count(), 1);
                assert_eq!(
                    git(&checkout.repo, &["show", "-s", "--format=%P", &parents]).await?,
                    original
                );
                assert_eq!(
                    git(&checkout.repo, &["show", "-s", "--format=%s", &merged]).await?,
                    "Second run commit"
                );
            }
        }

        git(
            &checkout.repo,
            &["commit", "--allow-empty", "-m", "After delivery"],
        )
        .await?;
        let successor = checkout.default_head().await?;
        assert_eq!(
            checkout
                .merge(PARENT, &head, "Delivery", "Reviewed", strategy)
                .await
                .unwrap(),
            merged
        );
        assert_eq!(checkout.default_head().await?, successor);
    }
    Ok(())
}

#[tokio::test]
async fn each_strategy_fences_review_and_checkout_and_discards_conflict_state() -> Result<()> {
    for strategy in [
        MergeStrategy::Squash,
        MergeStrategy::Rebase,
        MergeStrategy::Merge,
    ] {
        let fixture = Fixture::new().await?;
        let checkout = fixture.checkout(PARENT).await?;
        let base = checkout.default_head().await?;
        checkout.add(&base, None).await?;
        fs::write(checkout.worktree.join("file.txt"), "reviewed version\n")?;
        let head = checkout.snapshot("Run version").await?;
        let attempt = |approved| {
            let checkout = &checkout;
            async move {
                checkout
                    .merge(PARENT, approved, "Delivery", "Reviewed", strategy)
                    .await
                    .map_err(|failure| failure.code)
            }
        };

        assert_eq!(attempt(&base).await, Err(MergeError::MergeConflict));
        assert_eq!(checkout.default_head().await?, base);
        fs::write(checkout.repo.join("user.txt"), "untracked")?;
        assert_eq!(attempt(&head).await, Err(MergeError::CheckoutDirty));
        assert_eq!(
            fs::read_to_string(checkout.repo.join("user.txt"))?,
            "untracked"
        );
        fs::remove_file(checkout.repo.join("user.txt"))?;
        git(&checkout.repo, &["switch", "-c", "other"]).await?;
        assert_eq!(attempt(&head).await, Err(MergeError::NotOnDefaultBranch));
        assert_eq!(
            git(&checkout.repo, &["symbolic-ref", "HEAD"]).await?,
            "refs/heads/other"
        );

        git(&checkout.repo, &["switch", "main"]).await?;
        fs::write(checkout.repo.join("file.txt"), "primary checkout version\n")?;
        git(&checkout.repo, &["commit", "-am", "Local edits"]).await?;
        let original = checkout.default_head().await?;
        let original_worktrees = git(&checkout.repo, &["worktree", "list", "--porcelain"]).await?;
        assert_eq!(attempt(&head).await, Err(MergeError::MergeConflict));
        assert_eq!(checkout.default_head().await?, original);
        assert_eq!(
            git(&checkout.repo, &["symbolic-ref", "HEAD"]).await?,
            "refs/heads/main"
        );
        assert_eq!(git(&checkout.repo, &["status", "--porcelain"]).await?, "");
        assert_eq!(
            git(&checkout.repo, &["worktree", "list", "--porcelain"]).await?,
            original_worktrees
        );
        assert_eq!(
            fs::read_to_string(checkout.repo.join("file.txt"))?,
            "primary checkout version\n"
        );
        assert_eq!(
            fs::read_to_string(checkout.worktree.join("file.txt"))?,
            "reviewed version\n"
        );
    }
    Ok(())
}

#[tokio::test]
async fn merge_fast_forward_refuses_to_overwrite_ignored_local_files() -> Result<()> {
    let fixture = Fixture::new().await?;
    let checkout = fixture.checkout(PARENT).await?;
    let base = checkout.default_head().await?;
    checkout.add(&base, None).await?;
    fs::write(checkout.worktree.join("local.txt"), "reviewed")?;
    let head = checkout.snapshot("Track the file").await?;
    fs::write(checkout.repo.join(".git/info/exclude"), "/local.txt\n")?;
    fs::write(checkout.repo.join("local.txt"), "ignored local file")?;
    assert_eq!(
        checkout
            .merge(PARENT, &head, "Delivery", "Reviewed", MergeStrategy::Merge)
            .await
            .map_err(|failure| failure.code),
        Err(MergeError::MergeConflict)
    );
    assert_eq!(checkout.default_head().await?, base);
    assert_eq!(
        fs::read_to_string(checkout.repo.join("local.txt"))?,
        "ignored local file"
    );
    assert_eq!(git(&checkout.repo, &["status", "--porcelain"]).await?, "");
    Ok(())
}

#[tokio::test]
async fn rebase_does_not_drop_reviewed_edits_in_a_merge_commit() -> Result<()> {
    let fixture = Fixture::new().await?;
    let checkout = fixture.checkout(PARENT).await?;
    let side = fixture.checkout(CHILD).await?;
    let base = checkout.default_head().await?;
    checkout.add(&base, None).await?;
    side.add(&base, None).await?;
    fs::write(checkout.worktree.join("primary.txt"), "primary run change")?;
    checkout.snapshot("Primary run change").await?;
    fs::write(side.worktree.join("side.txt"), "side run change")?;
    let side_head = side.snapshot("Side run change").await?;
    git(
        &checkout.worktree,
        &["merge", "--no-ff", "--no-commit", "--", &side_head],
    )
    .await?;
    fs::write(
        checkout.worktree.join("reviewed.txt"),
        "reviewed merge-only edit",
    )?;
    let head = checkout
        .snapshot("Merge the side change with an extra edit")
        .await?;
    fs::write(checkout.repo.join("file.txt"), "new base")?;
    git(&checkout.repo, &["commit", "-am", "Advance default"]).await?;
    let original = checkout.default_head().await?;

    assert_eq!(
        checkout
            .merge(PARENT, &head, "Delivery", "Reviewed", MergeStrategy::Rebase)
            .await
            .map_err(|failure| failure.code),
        Err(MergeError::MergeConflict)
    );
    assert_eq!(checkout.default_head().await?, original);
    assert!(!checkout.repo.join("reviewed.txt").exists());

    checkout
        .merge(PARENT, &head, "Delivery", "Reviewed", MergeStrategy::Merge)
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(checkout.repo.join("reviewed.txt"))?,
        "reviewed merge-only edit"
    );
    Ok(())
}
