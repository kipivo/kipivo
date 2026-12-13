use super::*;
pub fn restore_checkpoint(worktree_path: &Path, commit_sha: &str) -> Result<(), String> {
    if commit_sha.starts_with('-') {
        return Err("Invalid Git revision".into());
    }
    git_stdout(worktree_path, &["reset", "--hard", commit_sha])?;
    Ok(())
}

// Build the same tree as review.ts without modifying the user's staging area.
pub fn review_tree(worktree: &Path) -> Result<String, String> {
    let index = PathBuf::from(git_stdout(
        worktree,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?);
    let temp = index.with_extension(format!("review-{}", std::process::id()));
    fs::copy(&index, &temp).map_err(|e| e.to_string())?;
    let git = |args: &[&str]| -> Result<String, String> {
        let mut child = git_command();
        child
            .current_dir(worktree)
            .env("GIT_INDEX_FILE", &temp)
            .args(args);
        let output = child.managed_output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("unable to snapshot worktree".into());
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    };
    let result = git(&["add", "-A"]).and_then(|_| git(&["write-tree"]));
    let _ = fs::remove_file(temp);
    result
}

pub fn merge_worktree_branch(
    root_path: &Path,
    worktree_path: &Path,
    branch_name: &str,
    strategy: MergeStrategy,
    expected_head_sha: &str,
    digest: &str,
) -> Result<String, String> {
    let current_head = git_stdout(root_path, &["rev-parse", "HEAD"])?;
    if current_head != expected_head_sha {
        return Err(format!(
            "HEAD mismatch: expected {expected_head_sha}, actual {current_head}"
        ));
    }

    if review_tree(worktree_path)? != digest {
        return Err("Review is stale".into());
    }
    if !git_stdout(root_path, &["status", "--porcelain"])?.is_empty() {
        return Err("Target worktree is not clean".into());
    }
    let parent = git_stdout(worktree_path, &["rev-parse", "HEAD"])?;
    if git_stdout(worktree_path, &["symbolic-ref", "--short", "HEAD"])? != branch_name {
        return Err("Worktree branch changed".into());
    }
    // Commit the immutable tree that passed review, never a subsequent add -A.
    if git_stdout(worktree_path, &["rev-parse", "HEAD^{tree}"])? != digest {
        let next = git_stdout(
            worktree_path,
            &[
                "-c",
                "user.name=Kipivo Runner",
                "-c",
                "user.email=runner@kipivo.local",
                "commit-tree",
                digest,
                "-p",
                &parent,
                "-m",
                "kipivo: reviewed worktree",
            ],
        )?;
        git_stdout(worktree_path, &["update-ref", "HEAD", &next, &parent])?;
        git_stdout(worktree_path, &["read-tree", digest])?;
    }
    // Resolve the same immutable commit that will be passed to Git, including after rebase.
    let checked_head = || -> Result<String, String> {
        let head = git_stdout(worktree_path, &["rev-parse", "HEAD"])?;
        let tree = format!("{head}^{{tree}}");
        if git_stdout(worktree_path, &["rev-parse", &tree])? != digest
            || git_stdout(root_path, &["rev-parse", "HEAD"])? != expected_head_sha
        {
            return Err("Revision changed during merge".into());
        }
        Ok(head)
    };
    let reviewed = checked_head()?;

    match strategy {
        MergeStrategy::KeepBranch => Ok(reviewed),
        MergeStrategy::Ff => {
            git_stdout(root_path, &["merge", "--ff-only", &reviewed])?;
            git_stdout(root_path, &["rev-parse", "HEAD"])
        }
        MergeStrategy::Squash => {
            git_stdout(root_path, &["merge", "--squash", &reviewed])?;
            git_stdout(
                root_path,
                &[
                    "-c",
                    "user.name=Kipivo Runner",
                    "-c",
                    "user.email=runner@kipivo.local",
                    "commit",
                    "-m",
                    &format!("kipivo: squash merge {branch_name}"),
                ],
            )?;
            git_stdout(root_path, &["rev-parse", "HEAD"])
        }
        MergeStrategy::Rebase => {
            git_stdout(worktree_path, &["rebase", expected_head_sha])?;
            let rebased = checked_head()?;
            git_stdout(root_path, &["merge", "--ff-only", &rebased])?;
            git_stdout(root_path, &["rev-parse", "HEAD"])
        }
    }
}
