use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};

use super::{Checkout, branch_head, git, root, run_branch};
use crate::{
    directory::verify_directory_binding,
    state::{Home, ProjectKind},
    wire::valid_id,
};

/// Resolves a locally linked Run branch without switching the main checkout,
/// or resolves the verified local folder for a directory project.
pub async fn local_run_worktree(
    home: &Home,
    project: &str,
    run: &str,
    branch: Option<&str>,
) -> Result<PathBuf> {
    ensure!(
        valid_id(project) && valid_id(run),
        "invalid worktree identifier"
    );
    let _lock = home.lock_worktrees()?;
    let binding = home
        .bindings()?
        .remove(project)
        .context("project is not linked locally")?;
    if binding.kind == ProjectKind::Directory {
        ensure!(branch.is_none(), "directory projects do not have branches");
        return verify_directory_binding(&binding);
    }
    let run_branch = run_branch(run);
    let branch = branch.unwrap_or(&run_branch);
    let restore_key = branch.strip_prefix("kipivo/restore/").filter(|key| {
        key.strip_prefix(run)
            .and_then(|rest| rest.strip_prefix('-'))
            .is_some_and(|suffix| {
                suffix.len() == 12
                    && suffix
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
            })
    });
    ensure!(
        branch == run_branch || restore_key.is_some(),
        "invalid run branch"
    );
    let checkout = Checkout::resolve(home, &binding, project, run).await?;
    let reference = format!("refs/heads/{branch}");
    branch_head(&checkout.repo, &reference).await?;
    let path = if let Some(key) = restore_key {
        checkout.worktree.with_file_name(format!("restore-{key}"))
    } else if checkout.worktree.symlink_metadata().is_ok() {
        checkout.worktree
    } else {
        checkout.worktree.with_file_name(format!("open-{run}"))
    };
    match path.symlink_metadata() {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && restore_key.is_none() => {
            git(
                &checkout.repo,
                &[
                    "worktree",
                    "add",
                    "--",
                    path.to_str().context("invalid worktree path")?,
                    branch,
                ],
            )
            .await?;
        }
        Err(error) => return Err(error.into()),
    }
    verify_worktree(&checkout.repo, &path, &reference).await?;
    Ok(path)
}

async fn verify_worktree(repository: &Path, worktree: &Path, reference: &str) -> Result<()> {
    ensure!(
        worktree.is_dir() && worktree.canonicalize()? == worktree,
        "invalid worktree directory"
    );
    let worktrees = git(repository, &["worktree", "list", "--porcelain", "-z"]).await?;
    let path = worktree.to_str().context("invalid worktree path")?;
    ensure!(
        worktrees.split("\0\0").any(|entry| {
            let mut fields = entry.split('\0');
            fields
                .next()
                .and_then(|field| field.strip_prefix("worktree "))
                == Some(path)
                && fields.any(|field| field.strip_prefix("branch ") == Some(reference))
        }) && root(worktree).await? == worktree
            && git(worktree, &["symbolic-ref", "HEAD"]).await? == reference,
        "worktree no longer belongs to the linked branch"
    );
    Ok(())
}
