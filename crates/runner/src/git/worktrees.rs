use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use super::{git, repository_root, run_branch};
use crate::{Home, wire::valid_id};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub project_id: String,
    pub path: PathBuf,
    pub branch: Option<String>,
    pub active: bool,
    pub locked: bool,
    pub size_bytes: u64,
    pub size_partial: bool,
}

#[derive(Serialize)]
pub struct PruneResult {
    pub path: PathBuf,
    pub removed: bool,
    pub reason: &'static str,
}

#[derive(Deserialize)]
struct RunRecord {
    project: Option<String>,
    #[serde(default)]
    cleanup: bool,
}

pub async fn list_worktrees(home: &Home) -> Result<Vec<Worktree>> {
    let daemon = home.daemon_running()?;
    let mut items = Vec::new();
    for (project_id, path) in directories(home)? {
        let worktree = git_worktree(&path).await.ok();
        let active = protected(home, &project_id, &path, daemon);
        let (size_bytes, size_partial) = size(&path);
        items.push(Worktree {
            project_id,
            active,
            locked: worktree.as_ref().is_some_and(|item| item.locked),
            branch: worktree.and_then(|item| item.branch),
            path,
            size_bytes,
            size_partial,
        });
    }
    Ok(items)
}

pub async fn prune_worktrees(home: &Home, force: bool) -> Result<Vec<PruneResult>> {
    let _daemon = home.stopped_daemon()?;
    let _worktrees = home.lock_worktrees()?;
    let mut result = Vec::new();
    for (project, path) in directories(home)? {
        let reason = prune_one(home, &project, &path, force).await;
        result.push(PruneResult {
            path,
            removed: reason == "removed",
            reason,
        });
    }
    Ok(result)
}

async fn prune_one(home: &Home, project: &str, path: &Path, force: bool) -> &'static str {
    if protected(home, project, path, false) {
        return "in use or awaiting reconciliation";
    }
    let Ok(tree) = git_worktree(path).await else {
        return if fs::remove_dir(path).is_ok() {
            "removed"
        } else {
            "unverified worktree"
        };
    };
    if tree.locked {
        return "locked by Git";
    }
    if !tree.is_managed(path) {
        return "unrecognized branch";
    }
    let (Some(common), Some(path_text)) = (tree.common.to_str(), path.to_str()) else {
        return "invalid path";
    };
    let mut args = vec!["--git-dir", common, "worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", path_text]);
    if git(&home.0, &args).await.is_ok() {
        "removed"
    } else {
        "Git refused removal (check for local changes or a lock)"
    }
}

fn directories(home: &Home) -> Result<Vec<(String, PathBuf)>> {
    let root = home.0.join("worktrees");
    match root.symlink_metadata() {
        Ok(meta) => ensure!(
            meta.is_dir() && root.canonicalize()? == root,
            "invalid worktrees root"
        ),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    }
    let mut paths = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if !valid_id(&id) || !entry.file_type()?.is_dir() {
            continue;
        }
        for item in fs::read_dir(entry.path())? {
            let item = item?;
            let path = item.path();
            if item.file_type()?.is_dir() && managed_name(&path).is_some() {
                paths.push((id.clone(), path));
            }
        }
    }
    paths.sort_unstable();
    Ok(paths)
}

fn managed_name(path: &Path) -> Option<(&str, &str)> {
    let name = path.file_name()?.to_str()?;
    for prefix in ["open-", "preview-"] {
        if let Some(id) = name.strip_prefix(prefix).filter(|id| valid_id(id)) {
            return Some((prefix, id));
        }
    }
    if let Some((id, suffix)) = name
        .strip_prefix("restore-")
        .and_then(|key| key.rsplit_once('-'))
        && valid_id(id)
        && suffix.len() == 12
        && suffix
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Some(("restore-", id));
    }
    valid_id(name).then_some(("", name))
}

fn protected(home: &Home, project: &str, path: &Path, daemon: bool) -> bool {
    let Some((prefix, id)) = managed_name(path) else {
        return true;
    };
    // Detached preview names are independent of the Run ID.
    if prefix == "preview-" {
        return daemon;
    }
    let directory = home.0.join("runs").join(id);
    let record = directory.join("run.json");
    match record.symlink_metadata() {
        Ok(meta) => {
            if !meta.is_file() || directory.canonicalize().as_ref().ok() != Some(&directory) {
                return true;
            }
            fs::read(record)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<RunRecord>(&bytes).ok())
                .is_none_or(|record| record.project.as_deref() != Some(project) || !record.cleanup)
        }
        Err(error) => error.kind() != ErrorKind::NotFound,
    }
}

struct GitWorktree {
    common: PathBuf,
    branch: Option<String>,
    locked: bool,
}

impl GitWorktree {
    fn is_managed(&self, path: &Path) -> bool {
        match managed_name(path) {
            Some(("preview-", _)) => self.branch.is_none(),
            Some(("restore-", _)) => self
                .branch
                .as_deref()
                .and_then(|branch| branch.strip_prefix("kipivo/restore/"))
                .is_some_and(|key| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .and_then(|name| name.strip_prefix("restore-"))
                        == Some(key)
                }),
            Some((_, id)) => self.branch.as_deref() == Some(&run_branch(id)),
            None => false,
        }
    }
}

async fn git_worktree(path: &Path) -> Result<GitWorktree> {
    ensure!(path.canonicalize()? == path, "worktree path changed");
    ensure!(
        path.join(".git").symlink_metadata()?.is_file() && repository_root(path).await? == path,
        "not a linked worktree"
    );
    let common = PathBuf::from(
        git(
            path,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await?,
    )
    .canonicalize()?;
    let admin =
        PathBuf::from(git(path, &["rev-parse", "--absolute-git-dir"]).await?).canonicalize()?;
    ensure!(
        admin.parent() == Some(common.join("worktrees").as_path()),
        "invalid Git worktree registration"
    );
    let entries = git(path, &["worktree", "list", "--porcelain", "-z"]).await?;
    let text = path.to_str().context("non-UTF-8 worktree path")?;
    for entry in entries.split("\0\0") {
        let mut fields = entry.split('\0');
        if fields
            .next()
            .and_then(|field| field.strip_prefix("worktree "))
            != Some(text)
        {
            continue;
        }
        let fields = fields.collect::<Vec<_>>();
        let branch = fields
            .iter()
            .find_map(|field| field.strip_prefix("branch refs/heads/"))
            .map(str::to_owned);
        let locked = fields
            .iter()
            .any(|field| *field == "locked" || field.starts_with("locked "));
        return Ok(GitWorktree {
            common,
            branch,
            locked,
        });
    }
    anyhow::bail!("worktree is missing from Git's registry")
}

fn size(path: &Path) -> (u64, bool) {
    let mut pending = vec![path.to_owned()];
    let mut count = 0;
    let mut total: u64 = 0;
    let mut partial = false;
    while let Some(directory) = pending.pop() {
        let Ok(entries) = fs::read_dir(directory) else {
            partial = true;
            continue;
        };
        for item in entries {
            count += 1;
            if count > 100_000 {
                return (total, true);
            }
            let Ok(item) = item else {
                partial = true;
                continue;
            };
            match item.path().symlink_metadata() {
                Ok(meta) if meta.is_dir() => pending.push(item.path()),
                Ok(meta) => total = total.saturating_add(meta.len()),
                Err(_) => partial = true,
            }
        }
    }
    (total, partial)
}
