//! Read-only checks for a host-managed checkout. Never print a path or accept
//! a revision expression. The host alone may decide to add or remove a tree.
use super::{REPOSITORY, open, reviewable};
use git2::{ErrorCode, IndexEntryExtendedFlag, IndexEntryFlag, Oid, Repository, StatusOptions};
use std::collections::BTreeSet;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;

fn check_config(repo: &Repository) -> Result<(), &'static str> {
    let registry = repo.commondir().join("worktrees");
    match fs::symlink_metadata(registry) {
        Ok(meta) if meta.is_dir() => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        _ => return Err(REPOSITORY),
    }
    // A checkout can run an external filter even with hooks disabled. Only
    // support self-contained local config for the Git mutation path.
    let config = repo.config().map_err(|_| REPOSITORY)?;
    let mut entries = config.entries(None).map_err(|_| REPOSITORY)?;
    while let Some(entry) = entries.next() {
        let entry = entry.map_err(|_| REPOSITORY)?;
        let key = entry.name().map_err(|_| REPOSITORY)?.to_ascii_lowercase();
        if entry.include_depth() > 0
            || key.starts_with("filter.")
            || key.starts_with("include.")
            || key.starts_with("includeif.")
            || matches!(key.as_str(), "extensions.worktreeconfig" | "core.worktree")
        {
            return Err(REPOSITORY);
        }
    }
    Ok(())
}

fn head(repo: &Repository) -> Result<Vec<u8>, &'static str> {
    repo.head()
        .and_then(|reference| reference.peel_to_commit())
        .map(|commit| commit.id().to_string().into_bytes())
        .map_err(|_| REPOSITORY)
}

pub(super) fn inspect(
    source: &Repository,
    args: &[String],
    input: impl Read,
) -> Result<Vec<u8>, &'static str> {
    if args.is_empty() {
        check_config(source)?;
        return head(source);
    }
    // Scheduled tasks authorize a commit, not whatever HEAD names at start.
    if let [flag, value] = args
        && flag == "--base"
    {
        if value.len() != 40 || !lower_hex(value) {
            return Err(REPOSITORY);
        }
        check_config(source)?;
        let oid = Oid::from_str(value).map_err(|_| REPOSITORY)?;
        let commit = source.find_commit(oid).map_err(|_| REPOSITORY)?;
        return Ok(commit.id().to_string().into_bytes());
    }
    let (checkout, id, mode) = match args {
        [path, id] => (path, id, ""),
        [path, id, flag] if matches!(flag.as_str(), "--clean" | "--review") => {
            (path, id, flag.as_str())
        }
        _ => return Err(REPOSITORY),
    };
    if id.len() != 32 || !lower_hex(id) {
        return Err(REPOSITORY);
    }
    let repo = open(checkout)?;
    let common = source.commondir().canonicalize().map_err(|_| REPOSITORY)?;
    let tree = source.find_worktree(id).map_err(|_| REPOSITORY)?;
    tree.validate().map_err(|_| REPOSITORY)?;
    let branch = format!("refs/heads/kipivo/task/{}", &id[..16]);
    if !repo.is_worktree()
        || repo.commondir().canonicalize().map_err(|_| REPOSITORY)? != common
        || repo.path().canonicalize().map_err(|_| REPOSITORY)? != common.join("worktrees").join(id)
        || tree.path().canonicalize().map_err(|_| REPOSITORY)?
            != Path::new(checkout).canonicalize().map_err(|_| REPOSITORY)?
        || repo.head().map_err(|_| REPOSITORY)?.name().ok() != Some(branch.as_str())
    {
        return Err(REPOSITORY);
    }
    if mode == "--review" {
        return review(&repo, input);
    }
    if mode == "--clean" {
        check_config(source)?;
        // This must include ignored, hidden and generated files, even though
        // the ordinary Changes view deliberately excludes those paths.
        let index = repo.index().map_err(|_| REPOSITORY)?;
        if index.iter().any(|entry| {
            IndexEntryFlag::from_bits_truncate(entry.flags).is_valid()
                || IndexEntryExtendedFlag::from_bits_truncate(entry.flags_extended)
                    .is_skip_worktree()
        }) {
            // Git can intentionally hide a local edit behind these index bits.
            return Ok(b"dirty".to_vec());
        }
        let mut options = StatusOptions::new();
        options
            .include_untracked(true)
            .include_ignored(true)
            .include_unreadable(true)
            .update_index(false);
        if !repo
            .statuses(Some(&mut options))
            .map_err(|_| REPOSITORY)?
            .is_empty()
        {
            return Ok(b"dirty".to_vec());
        }
    }
    head(&repo)
}

fn lower_hex(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn ignored_outputs<'a>(
    mut requested: BTreeSet<&'a str>,
    rows: &[super::Row],
    mut ignored: impl FnMut(&str) -> Result<bool, &'static str>,
) -> Result<Vec<&'a str>, &'static str> {
    // Only paths absent from the ordinary page need a per-file status query.
    for (_, name, _) in rows {
        requested.remove(name.as_str());
        if requested.is_empty() {
            break;
        }
    }
    let mut outputs = Vec::new();
    for name in requested {
        if ignored(name)? {
            outputs.push(name);
        }
    }
    Ok(outputs)
}

// The host supplies only names created by this task. Never enumerate ignored
// files or make them part of the ordinary Changes panel.
fn review(repo: &Repository, names: impl Read) -> Result<Vec<u8>, &'static str> {
    const MAX_OUTPUTS: usize = 128;
    const MAX_BYTES: usize = MAX_OUTPUTS * (1024 + 1);
    let mut input = String::new();
    names
        .take((MAX_BYTES + 1) as u64)
        .read_to_string(&mut input)
        .map_err(|_| REPOSITORY)?;
    if input.len() > MAX_BYTES || !input.ends_with('\0') {
        return Err(REPOSITORY);
    }
    let mut requested = BTreeSet::new();
    for (i, name) in input.split_terminator('\0').enumerate() {
        if i >= MAX_OUTPUTS || !reviewable(name) {
            return Err(REPOSITORY);
        }
        requested.insert(name);
    }
    let before = head(repo)?;
    let rows = super::status_rows(repo)?;
    let ignored = ignored_outputs(requested, &rows, |name| {
        match repo.status_file(Path::new(name)) {
            Ok(status) => Ok(status.is_ignored()),
            Err(e) if e.code() == ErrorCode::NotFound => Ok(false),
            Err(_) => Err(REPOSITORY),
        }
    })?;
    // A count prefixes an ordinary git-view page. Only the requested ignored
    // outputs may occupy its leading rows. Keep the normal 300-file limit.
    let mut out = (ignored.len() as u32).to_be_bytes().to_vec();
    out.extend(super::summary(repo)?);
    if head(repo)? != before {
        return Err(REPOSITORY);
    }
    super::write_status(
        &mut out,
        ignored
            .into_iter()
            .map(|name| (true, name.to_owned(), *b"??"))
            .chain(rows),
    );
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_probes_only_unlisted_task_outputs() {
        let rows: Vec<_> = (0..128)
            .map(|i| (true, format!("output-{i}"), *b"??"))
            .collect();
        let mut requested: BTreeSet<_> = rows.iter().map(|(_, name, _)| name.as_str()).collect();
        assert_eq!(
            ignored_outputs(requested.clone(), &rows, |_| panic!(
                "redundant status query"
            )),
            Ok(vec![])
        );
        requested.extend(["missing", "ignored/z", "ignored/a", "ignored/z"]);
        let mut queried = Vec::new();
        let outputs = ignored_outputs(requested, &rows, |name| {
            queried.push(name.to_owned());
            Ok(name.starts_with("ignored/"))
        })
        .unwrap();
        assert_eq!(queried, ["ignored/a", "ignored/z", "missing"]);
        assert_eq!(outputs, ["ignored/a", "ignored/z"]);
    }
}
