use anyhow::{Result, ensure};

use super::{Checkout, branch_head, commit_sha, git, root};
use crate::{
    state::Home,
    wire::{CheckpointError, valid_id, valid_sha},
};

fn checkpoint_ref(run: &str) -> String {
    format!("refs/kipivo/checkpoints/{run}")
}

impl Checkout {
    pub(crate) async fn save_checkpoint(&self, run: &str, head: &str) -> Result<()> {
        ensure!(valid_id(run) && valid_sha(head), "invalid checkpoint");
        ensure!(
            branch_head(&self.repo, &format!("refs/heads/{}", self.branch)).await? == head,
            "run branch changed before checkpoint creation"
        );
        git(&self.repo, &["update-ref", &checkpoint_ref(run), head]).await?;
        Ok(())
    }
}

pub(crate) async fn restore_checkpoint(
    home: &Home,
    run: &str,
    target: &str,
) -> std::result::Result<String, CheckpointError> {
    if !valid_id(run) || !valid_sha(target) {
        return Err(CheckpointError::CheckpointInvalid);
    }
    let bindings = home
        .bindings()
        .map_err(|_| CheckpointError::CheckpointFailed)?;
    let mut found = None;
    for (project, binding) in bindings {
        let Ok(checkout) = Checkout::resolve(home, &binding, &project, run).await else {
            continue;
        };
        if commit_sha(&checkout.repo, &checkpoint_ref(run))
            .await
            .as_deref()
            .ok()
            == Some(target)
        {
            if found.is_some() {
                return Err(CheckpointError::CheckpointInvalid);
            }
            found = Some(checkout);
        }
    }
    let checkout = found.ok_or(CheckpointError::CheckpointInvalid)?;
    restore_isolated(checkout, run, target)
        .await
        .map_err(|_| CheckpointError::CheckpointFailed)
}

async fn restore_isolated(mut checkout: Checkout, run: &str, target: &str) -> Result<String> {
    let key = format!("{run}-{}", &target[..12]);
    checkout.branch = format!("kipivo/restore/{key}");
    checkout.worktree = checkout.worktree.with_file_name(format!("restore-{key}"));
    let reference = format!("refs/heads/{}", checkout.branch);
    match checkout.worktree.symlink_metadata() {
        Ok(metadata) => {
            ensure!(
                metadata.is_dir() && root(&checkout.worktree).await? == checkout.worktree,
                "invalid restore worktree"
            );
            ensure!(
                git(&checkout.worktree, &["symbolic-ref", "HEAD"]).await? == reference
                    && commit_sha(&checkout.worktree, "HEAD").await? == target,
                "restore worktree has moved"
            );
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Ok(current) = commit_sha(&checkout.repo, &reference).await {
                ensure!(current == target, "restore branch has moved");
                git(
                    &checkout.repo,
                    &[
                        "worktree",
                        "add",
                        "--",
                        checkout.worktree_path()?,
                        &checkout.branch,
                    ],
                )
                .await?;
            } else {
                checkout.add(target, None).await?;
            }
        }
        Err(error) => return Err(error.into()),
    }
    Ok(checkout.branch)
}
