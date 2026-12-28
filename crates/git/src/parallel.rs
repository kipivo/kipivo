//! Optional parallel status scan for large worktrees. All filtering and
//! status decoding are shared with the single-scan path.
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use git2::{Index, Repository, Tree};

use super::{Row, open, page, reviewable};

const WORKERS: usize = 3;
const MAX_ROOTS: usize = 512;

fn weights(
    index: &Index,
    tree: &Tree<'_>,
    directory: &Path,
    prefix: &str,
) -> Option<BTreeMap<String, usize>> {
    let mut counts = BTreeMap::<String, usize>::new();
    let mut include = |name: &str, weight| {
        if name.starts_with('.') {
            return Some(());
        }
        if let Some(n) = counts.get_mut(name) {
            *n += weight;
        } else {
            if name.is_empty()
                || name.len() > 255
                || counts.len() >= MAX_ROOTS
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
            {
                return None;
            }
            counts.insert(name.into(), weight);
        }
        Some(())
    };
    // Names on disk alone omit removed directories and index-only additions.
    for entry in index.iter() {
        if let Some(path) = entry.path.strip_prefix(prefix.as_bytes()) {
            let root = path.split(|b| *b == b'/').next()?;
            include(str::from_utf8(root).ok()?, 1)?;
        }
    }
    for entry in tree.iter() {
        include(entry.name().ok()?, 0)?;
    }
    for entry in fs::read_dir(directory).ok()? {
        include(entry.ok()?.file_name().to_str()?, 0)?;
    }

    // A case-insensitive worktree can otherwise match the same path twice.
    let unique: BTreeSet<_> = counts.keys().map(|k| k.to_ascii_lowercase()).collect();
    if unique.len() != counts.len() {
        return None;
    }
    Some(counts)
}

fn partition(
    repo: &Repository,
    index: &Index,
    tree: &Tree<'_>,
    directory: &Path,
) -> Option<[Vec<String>; WORKERS]> {
    let mut counts = weights(index, tree, directory, "")?;
    // A large source tree may live entirely below one top-level directory.
    // Split it once, only when HEAD and disk agree it is a real directory.
    if let Some((name, _)) = counts.iter().find(|(_, n)| **n * 2 > index.len()) {
        let name = name.clone();
        let child = directory.join(&name);
        if !reviewable(&name)
            || !child.symlink_metadata().ok()?.is_dir()
            || child.canonicalize().ok()? != directory.canonicalize().ok()?.join(&name)
        {
            return None;
        }
        let subtree = repo.find_tree(tree.get_name(&name)?.id()).ok()?;
        let prefix = format!("{name}/");
        let children = weights(index, &subtree, &child, &prefix)?;
        counts.remove(&name);
        if counts.len() + children.len() > MAX_ROOTS {
            return None;
        }
        for (part, n) in children {
            counts.insert(format!("{prefix}{part}"), n);
        }
    }
    let mut groups = [const { Vec::new() }; WORKERS];
    let mut seen = 0;
    for (root, n) in counts {
        if n * 2 > index.len() {
            return None;
        }
        // Keep pathspecs contiguous and divide work by tracked file count.
        let group = (seen * WORKERS / index.len()).min(WORKERS - 1);
        groups[group].push(root);
        seen += n;
    }
    if groups.iter().any(Vec::is_empty) {
        return None;
    }
    Some(groups)
}

// Only distribute large, wide worktrees. Each worker owns a separate handle.
// Fall back to one complete scan if the snapshot changes or partitioning is
// ambiguous. Bound both index replication and the number of pathspecs.
pub(super) fn scan(repo: &Repository) -> Option<Vec<Row>> {
    let directory = repo.workdir()?;
    let raw = directory.to_str()?;
    let index_path = repo.path().join("index");
    let metadata = fs::metadata(&index_path).ok()?;
    if !(512 * 1024..=8 * 1024 * 1024).contains(&metadata.len()) {
        return None;
    }
    let stamp = (metadata.len(), metadata.modified().ok()?);
    let index = repo.index().ok()?;
    if index.len() < 5000
        || index.has_conflicts()
        || std::thread::available_parallelism().ok()?.get() < WORKERS
    {
        return None;
    }
    let tree = repo.head().ok()?.peel_to_tree().ok()?;
    let groups = partition(repo, &index, &tree, directory)?;
    let mut rows = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for group in &groups[1..] {
            handles.push(
                std::thread::Builder::new()
                    .spawn_scoped(scope, move || page(&open(raw)?, group))
                    .ok()?,
            );
        }
        let mut rows = page(repo, &groups[0]).ok()?;
        for handle in handles {
            rows.extend(handle.join().ok()?.ok()?);
        }
        Some(rows)
    })?;
    let current = fs::metadata(index_path).ok()?;
    if repo.head().ok()?.peel_to_tree().ok()?.id() != tree.id()
        || (current.len(), current.modified().ok()?) != stamp
    {
        return None;
    }
    rows.sort_unstable();
    if rows.windows(2).any(|pair| pair[0].1 == pair[1].1) {
        return None;
    }
    Some(rows)
}
