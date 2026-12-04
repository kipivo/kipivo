use anyhow::Result;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use super::DirectoryDiff;
use crate::wire::valid_changed_files;

const MAX_SNAPSHOT_FILES: usize = 20_000;
const MAX_HASH_BYTES: u64 = 256 * 1024;
const MAX_TEXT_FILE_BYTES: u64 = 64 * 1024;
const MAX_TEXT_CACHE_BYTES: usize = 4 * 1024 * 1024;
const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    ".venv",
    "__pycache__",
    ".kipivo",
];

#[derive(Clone, Debug, PartialEq, Eq)]
struct FileEntry {
    len: u64,
    mtime_nanos: Option<i128>,
    digest: Option<[u8; 32]>,
    text: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct DirectorySnapshot {
    files: BTreeMap<String, FileEntry>,
    capped: bool,
}

impl DirectorySnapshot {
    pub(crate) fn capture(root: &Path) -> Result<Self> {
        let mut snapshot = Self::default();
        let mut text_cache_bytes = 0usize;
        let mut stack = vec![(root.to_path_buf(), String::new())];

        while let Some((dir, prefix)) = stack.pop() {
            let entries = match fs::read_dir(&dir) {
                Ok(entries) => entries,
                Err(_) => continue,
            };
            let mut children = Vec::new();
            for entry in entries.flatten() {
                let name = entry.file_name();
                let Some(name_str) = name.to_str() else {
                    continue;
                };
                if name_str.is_empty()
                    || name_str.contains(['/', '\\', '\0'])
                    || name_str.chars().any(|ch| (ch as u32) < 32)
                {
                    continue;
                }
                children.push((name_str.to_owned(), entry.path()));
            }
            children.sort_by(|a, b| b.0.cmp(&a.0));
            for (name, path) in children {
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                let ft = meta.file_type();
                if ft.is_symlink() {
                    continue;
                }
                let rel = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                if ft.is_dir() {
                    if IGNORED_DIRS.contains(&name.as_str()) {
                        continue;
                    }
                    stack.push((path, rel));
                } else if ft.is_file() {
                    if snapshot.files.len() >= MAX_SNAPSHOT_FILES {
                        snapshot.capped = true;
                        return Ok(snapshot);
                    }
                    let len = meta.len();
                    let mtime_nanos = meta
                        .modified()
                        .ok()
                        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                        .map(|duration| duration.as_nanos() as i128);
                    let mut digest = None;
                    let mut text = None;
                    if len <= MAX_HASH_BYTES
                        && let Ok(bytes) = fs::read(&path)
                    {
                        let mut hasher = Sha256::new();
                        hasher.update(&bytes);
                        digest = Some(hasher.finalize().into());
                        if len <= MAX_TEXT_FILE_BYTES
                            && text_cache_bytes.saturating_add(bytes.len()) <= MAX_TEXT_CACHE_BYTES
                            && !bytes.contains(&0)
                            && let Ok(content) = String::from_utf8(bytes)
                        {
                            text_cache_bytes += content.len();
                            text = Some(content);
                        }
                    }
                    snapshot.files.insert(
                        rel,
                        FileEntry {
                            len,
                            mtime_nanos,
                            digest,
                            text,
                        },
                    );
                }
            }
        }
        Ok(snapshot)
    }

    pub(crate) fn diff(before: &Self, after: &Self, max_bytes: usize) -> DirectoryDiff {
        let mut changed = Vec::new();
        let mut diff_out = String::new();
        let mut truncated = before.capped || after.capped;

        let mut all_paths = BTreeMap::<&str, (Option<&FileEntry>, Option<&FileEntry>)>::new();
        for (path, entry) in &before.files {
            all_paths.insert(path.as_str(), (Some(entry), None));
        }
        for (path, entry) in &after.files {
            all_paths
                .entry(path.as_str())
                .and_modify(|slot| slot.1 = Some(entry))
                .or_insert((None, Some(entry)));
        }

        for (path, (old, new)) in all_paths {
            let modified = match (old, new) {
                (Some(a), Some(b)) => !entries_equal(a, b),
                _ => true,
            };
            if !modified {
                continue;
            }
            if changed.len() < 2048 {
                changed.push(path.to_owned());
            } else {
                truncated = true;
            }
            if !truncated {
                let section = format_file_diff(path, old, new);
                if diff_out.len() + section.len() <= max_bytes {
                    diff_out.push_str(&section);
                } else {
                    let remaining = max_bytes.saturating_sub(diff_out.len());
                    if remaining > 0 {
                        let boundary = floor_char_boundary(&section, remaining);
                        diff_out.push_str(&section[..boundary]);
                    }
                    truncated = true;
                }
            }
        }

        if !valid_changed_files(&changed) {
            changed.clear();
        }
        DirectoryDiff {
            changed_files: changed,
            diff: diff_out,
            truncated,
        }
    }
}

fn entries_equal(a: &FileEntry, b: &FileEntry) -> bool {
    if a.len != b.len {
        return false;
    }
    match (a.digest, b.digest) {
        (Some(da), Some(db)) => da == db,
        _ => a.mtime_nanos == b.mtime_nanos,
    }
}

fn format_file_diff(path: &str, old: Option<&FileEntry>, new: Option<&FileEntry>) -> String {
    let mut out = format!("diff --git a/{path} b/{path}\n");
    match (old, new) {
        (None, Some(after)) => {
            out.push_str("new file mode 100644\n");
            if let Some(text) = &after.text {
                let lines: Vec<&str> = text.lines().collect();
                out.push_str(&format!("--- /dev/null\n+++ b/{path}\n"));
                if !lines.is_empty() {
                    out.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
                    for line in lines {
                        out.push('+');
                        out.push_str(line);
                        out.push('\n');
                    }
                }
            } else {
                out.push_str(&format!(
                    "Binary or large file added ({} bytes)\n",
                    after.len
                ));
            }
        }
        (Some(before), None) => {
            out.push_str("deleted file mode 100644\n");
            if let Some(text) = &before.text {
                let lines: Vec<&str> = text.lines().collect();
                out.push_str(&format!("--- a/{path}\n+++ /dev/null\n"));
                if !lines.is_empty() {
                    out.push_str(&format!("@@ -1,{} +0,0 @@\n", lines.len()));
                    for line in lines {
                        out.push('-');
                        out.push_str(line);
                        out.push('\n');
                    }
                }
            } else {
                out.push_str(&format!(
                    "Binary or large file deleted ({} bytes)\n",
                    before.len
                ));
            }
        }
        (Some(before), Some(after)) => {
            if let (Some(old_text), Some(new_text)) = (&before.text, &after.text) {
                let old_lines: Vec<&str> = old_text.lines().collect();
                let new_lines: Vec<&str> = new_text.lines().collect();
                let prefix = old_lines
                    .iter()
                    .zip(new_lines.iter())
                    .take_while(|(a, b)| a == b)
                    .count();
                let mut suffix = 0usize;
                while suffix < old_lines.len().saturating_sub(prefix)
                    && suffix < new_lines.len().saturating_sub(prefix)
                    && old_lines[old_lines.len() - 1 - suffix]
                        == new_lines[new_lines.len() - 1 - suffix]
                {
                    suffix += 1;
                }
                let ctx_start = prefix.saturating_sub(3);
                let old_end = (old_lines.len() - suffix + 3).min(old_lines.len());
                let new_end = (new_lines.len() - suffix + 3).min(new_lines.len());
                let old_count = old_end.saturating_sub(ctx_start);
                let new_count = new_end.saturating_sub(ctx_start);
                out.push_str(&format!("--- a/{path}\n+++ b/{path}\n"));
                out.push_str(&format!(
                    "@@ -{},{} +{},{} @@\n",
                    ctx_start + 1,
                    old_count,
                    ctx_start + 1,
                    new_count
                ));
                for line in &old_lines[ctx_start..prefix] {
                    out.push(' ');
                    out.push_str(line);
                    out.push('\n');
                }
                for line in &old_lines[prefix..old_lines.len() - suffix] {
                    out.push('-');
                    out.push_str(line);
                    out.push('\n');
                }
                for line in &new_lines[prefix..new_lines.len() - suffix] {
                    out.push('+');
                    out.push_str(line);
                    out.push('\n');
                }
                for line in &old_lines[old_lines.len() - suffix..old_end] {
                    out.push(' ');
                    out.push_str(line);
                    out.push('\n');
                }
            } else {
                out.push_str(&format!(
                    "Binary or large file modified ({} -> {} bytes)\n",
                    before.len, after.len
                ));
            }
        }
        (None, None) => {}
    }
    out
}

fn floor_char_boundary(value: &str, max_bytes: usize) -> usize {
    let mut end = max_bytes.min(value.len());
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    end
}
