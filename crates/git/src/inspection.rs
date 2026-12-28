//! Client-only baseline reads. Never include working file bytes or partial results.
use super::{FILE, eligible, reviewable, status, status_options};
use git2::{ErrorCode, ObjectType, Oid, Repository, Status};
use std::io::Read;
use std::path::Path;

const MAX_VIEW: usize = 256 << 10;
const MAX_REFERENCES: usize = 12;
const MAX_NAMES: usize = MAX_REFERENCES * (1024 + 1);

pub(super) fn batch(repo: &Repository, input: impl Read) -> Result<Vec<u8>, &'static str> {
    let mut raw = String::new();
    input
        .take((MAX_NAMES + 1) as u64)
        .read_to_string(&mut raw)
        .map_err(|_| FILE)?;
    if raw.len() > MAX_NAMES || !raw.ends_with('\0') {
        return Err(FILE);
    }
    let mut names = Vec::new();
    for name in raw.split_terminator('\0') {
        if names.len() >= MAX_REFERENCES || !reviewable(name) || names.contains(&name) {
            return Err(FILE);
        }
        names.push(name);
    }
    let mut out = Vec::new();
    selected(repo, &names, |name, data| {
        // Echo the exact path so a reordered reply cannot change attribution.
        out.extend(name.as_bytes());
        out.push(0);
        out.extend(data);
        out.push(0);
    })?;
    Ok(out)
}

pub(super) fn single(repo: &Repository, name: &str) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::new();
    selected(repo, &[name], |_, data| out = data)?;
    Ok(out)
}

fn revision(repo: &Repository) -> Result<Option<(Vec<u8>, Oid)>, &'static str> {
    match repo.head() {
        Ok(head) => Ok(Some((
            head.name_bytes().to_vec(),
            head.peel_to_commit().map_err(|_| FILE)?.id(),
        ))),
        Err(e) if e.code() == ErrorCode::UnbornBranch => Ok(None),
        Err(_) => Err(FILE),
    }
}

fn selected(
    repo: &Repository,
    names: &[&str],
    mut collect: impl FnMut(&str, Vec<u8>),
) -> Result<(), &'static str> {
    let before = revision(repo)?;
    let tree = before
        .as_ref()
        .map(|(_, id)| {
            repo.find_commit(*id)
                .and_then(|c| c.tree())
                .map_err(|_| FILE)
        })
        .transpose()?;
    // Check only the exact paths selected from the host's approved page.
    let mut options = status_options();
    options.disable_pathspec_match(true);
    for &name in names {
        options.pathspec(name).map_err(|_| FILE)?;
    }
    let entries = repo.statuses(Some(&mut options)).map_err(|_| FILE)?;
    let index = repo.index().map_err(|_| FILE)?;
    for &name in names {
        let entry = entries
            .iter()
            .find(|e| e.path_bytes() == name.as_bytes() && eligible(e))
            .ok_or(FILE)?;
        let flags = status(&index, name, entry.status());
        if flags.is_empty() {
            return Err(FILE);
        }
        collect(name, inspect(repo, tree.as_ref(), name, flags)?);
    }
    if revision(repo)? != before {
        return Err(FILE);
    }
    Ok(())
}

fn inspect(
    repo: &Repository,
    tree: Option<&git2::Tree<'_>>,
    name: &str,
    status: Status,
) -> Result<Vec<u8>, &'static str> {
    let deleted = status.is_wt_deleted() || (status.is_index_deleted() && !status.is_wt_new());
    let mut out = if deleted {
        b"deleted\0".to_vec()
    } else {
        b"worktree\0".to_vec()
    };
    if status == Status::WT_NEW || status.is_index_new() {
        return Ok(out);
    }
    let tree = tree.ok_or(FILE)?;
    let entry = match tree.get_path(Path::new(name)) {
        Ok(entry) => entry,
        Err(e) if status.is_conflicted() && e.code() == git2::ErrorCode::NotFound => {
            return Ok(out);
        }
        Err(_) => return Err(FILE),
    };
    if !matches!(entry.filemode(), 0o100644 | 0o100755) {
        return Err(FILE);
    }
    let (size, kind) = repo
        .odb()
        .and_then(|db| db.read_header(entry.id()))
        .map_err(|_| FILE)?;
    if size > MAX_VIEW || kind != ObjectType::Blob {
        return Err(FILE);
    }
    let blob = repo.find_blob(entry.id()).map_err(|_| FILE)?;
    let bytes = blob.content();
    if bytes.len() != size
        || bytes.contains(&0)
        || str::from_utf8(bytes).is_err()
        || bytes.iter().filter(|&&b| b == b'\n').count() > 3500
    {
        return Err(FILE);
    }
    out.extend_from_slice(bytes);
    Ok(out)
}
