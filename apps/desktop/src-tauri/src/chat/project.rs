//! Project-scoped file names, read-only Git inspection and single-file edit proposals.
use super::ChatError;
use git2::{Delta, DiffOptions, FileMode, Patch, Repository};
use std::{
    fs,
    path::{Path, PathBuf},
};

mod review;
pub(super) use review::Proposal;
const MAX_PATCH: usize = 96 * 1024;
const MAX_FILE: u64 = 512 * 1024;
const FAILED: ChatError = ChatError::FolderOpenFailed;

#[derive(serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Inspect {
    Files,
    Changes,
    Diff { path: String },
    Preview { patch: String },
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    path: String,
    status: String,
    added: Option<u32>,
    removed: Option<u32>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Inspection {
    Files {
        paths: Vec<String>,
        truncated: bool,
    },
    Changes {
        branch: Option<String>,
        files: Vec<Change>,
        truncated: bool,
    },
    Diff {
        text: String,
        truncated: bool,
        before: Option<String>,
        after: Option<String>,
    },
    Preview {
        path: String,
        text: String,
        revision: String,
    },
}

fn valid_segment(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 200
        || name.starts_with('.')
        || name.trim() != name
        || name.ends_with('.')
        || name.contains(['\\', '/', ':'])
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "target"
            | "node_modules"
            | "vendor"
            | "coverage"
            | "dist"
            | "build"
            | "__pycache__"
            | "id_rsa"
            | "id_ed25519"
            | "id_ecdsa"
            | "id_dsa"
            | "keychain"
    )
}

fn valid_dir_part(name: &str) -> bool {
    valid_segment(name)
}

fn valid_file_part(name: &str) -> bool {
    if !valid_segment(name) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    if matches!(lower.as_str(), "credentials" | "secrets") {
        return false;
    }
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext);
    if matches!(
        ext,
        Some("key" | "pem" | "pfx" | "p12" | "kdbx" | "sqlite" | "sqlite3" | "db" | "jks")
    ) {
        return false;
    }
    // Block common secret/credential data files without hiding source directories
    // or code modules such as `packages/auth/`, `src/credentials/` or `tokens.css`.
    let sensitive_stem = matches!(
        lower.split('.').next(),
        Some("credential" | "credentials" | "secret" | "secrets" | "token" | "tokens" | "auth")
    );
    let data_ext = matches!(
        ext,
        Some(
            "json"
                | "yaml"
                | "yml"
                | "toml"
                | "ini"
                | "cfg"
                | "conf"
                | "env"
                | "txt"
                | "properties"
        )
    );
    !(sensitive_stem && data_ext)
}

fn valid_path(path: &str) -> bool {
    if path.len() > 512 || path.is_empty() {
        return false;
    }
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        let valid = if parts.peek().is_some() {
            valid_dir_part(part)
        } else {
            valid_file_part(part)
        };
        if !valid {
            return false;
        }
    }
    true
}

fn safe_root(root: &Path) -> Result<(), ChatError> {
    if !root.is_absolute() || !root.is_dir() || root.canonicalize().map_err(|_| FAILED)? != root {
        return Err(FAILED);
    }
    Ok(())
}

fn directory_names(root: &Path) -> Result<Inspection, ChatError> {
    let mut directories = vec![PathBuf::new()];
    let mut paths = vec![];
    let mut budget = 16_000usize;
    while let Some(dir) = directories.pop() {
        let absolute = root.join(&dir);
        if absolute.canonicalize().ok().as_deref() != Some(&absolute) {
            continue;
        }
        let Ok(entries) = fs::read_dir(&absolute) else {
            if dir.as_os_str().is_empty() {
                return Err(FAILED);
            }
            continue;
        };
        for entry in entries.flatten() {
            if paths.len() >= 4000 || budget == 0 {
                paths.sort_unstable();
                return Ok(Inspection::Files {
                    paths,
                    truncated: true,
                });
            }
            budget -= 1;
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name();
            let valid = |n: &&str| {
                if kind.is_dir() {
                    valid_dir_part(n)
                } else {
                    valid_file_part(n)
                }
            };
            let Some(name) = name.to_str().filter(valid) else {
                continue;
            };
            let rel = dir.join(name);
            let Some(path) = rel.to_str().filter(|s| s.len() <= 512) else {
                continue;
            };
            if kind.is_dir() && rel.components().count() <= 24 {
                directories.push(rel);
            } else if kind.is_file() {
                paths.push(path.replace(std::path::MAIN_SEPARATOR, "/"));
            }
        }
    }
    paths.sort_unstable();
    Ok(Inspection::Files {
        paths,
        truncated: false,
    })
}

fn git(root: &Path, only: Option<&str>) -> Result<Inspection, ChatError> {
    // Do not walk up to a parent repository or follow a redirected worktree.
    let repo = Repository::open(root).map_err(|_| FAILED)?;
    if repo
        .workdir()
        .and_then(|p| p.canonicalize().ok())
        .as_deref()
        != Some(root)
    {
        return Err(FAILED);
    }
    let head = match repo.head() {
        Ok(head) => Some(head),
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => None,
        Err(_) => return Err(FAILED),
    };
    let tree = head
        .as_ref()
        .map(|r| r.peel_to_tree())
        .transpose()
        .map_err(|_| FAILED)?;
    let mut opts = DiffOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .ignore_submodules(true)
        .show_untracked_content(true)
        .max_size(MAX_FILE as i64);
    if let Some(path) = only {
        if !valid_path(path) {
            return Err(FAILED);
        }
        opts.disable_pathspec_match(true)
            .pathspec(path)
            .map_err(|_| FAILED)?;
    }
    let diff = repo
        .diff_tree_to_workdir_with_index(tree.as_ref(), Some(&mut opts))
        .map_err(|_| FAILED)?;
    let mut files = vec![];
    let mut truncated = false;
    for (index, delta) in diff.deltas().enumerate() {
        if files.len() >= 128 {
            truncated = true;
            break;
        }
        let new = delta.new_file();
        let old = delta.old_file();
        let Some(path) = new.path().or_else(|| old.path()).and_then(|p| p.to_str()) else {
            continue;
        };
        if !valid_path(path)
            || only.is_some_and(|p| p != path)
            || [old.mode(), new.mode()]
                .iter()
                .any(|m| matches!(m, FileMode::Link | FileMode::Commit | FileMode::Tree))
        {
            truncated = true;
            continue;
        }
        let status = match delta.status() {
            Delta::Untracked | Delta::Added => "added",
            Delta::Deleted => "deleted",
            Delta::Modified => "modified",
            _ => "other",
        };
        let patch = if old.size().max(new.size()) <= MAX_FILE {
            Patch::from_diff(&diff, index).ok().flatten()
        } else {
            None
        };
        if only.is_some() {
            let buf = patch.ok_or(FAILED)?.to_buf().map_err(|_| FAILED)?;
            let text = std::str::from_utf8(&buf).map_err(|_| FAILED)?;
            let end = text.floor_char_boundary(text.len().min(MAX_PATCH));
            // Versions are only available for a path in the actual change list.
            // Keep large files, deleted sides and binary data out of the response.
            let before = tree
                .as_ref()
                .and_then(|tree| tree.get_path(Path::new(path)).ok())
                .and_then(|entry| repo.find_blob(entry.id()).ok())
                .filter(|blob| blob.size() <= MAX_PATCH && !blob.is_binary())
                .and_then(|blob| std::str::from_utf8(blob.content()).ok().map(str::to_owned));
            let after = if delta.status() == Delta::Deleted {
                None
            } else {
                review::read(root, path)
                    .ok()
                    .map(|(content, _, _)| content)
                    .filter(|s| s.len() <= MAX_PATCH)
            };
            return Ok(Inspection::Diff {
                text: text[..end].to_owned(),
                truncated: end < text.len(),
                before,
                after,
            });
        }
        let stats = patch.and_then(|p| p.line_stats().ok());
        files.push(Change {
            path: path.to_owned(),
            status: status.to_owned(),
            added: stats.map(|(_, a, _)| a as u32),
            removed: stats.map(|(_, _, r)| r as u32),
        });
    }
    if only.is_some() {
        return Err(FAILED);
    }
    let branch = head
        .as_ref()
        .and_then(|r| r.shorthand().ok())
        .map(str::to_owned);
    Ok(Inspection::Changes {
        branch,
        files,
        truncated,
    })
}

pub(super) fn inspect(
    root: &Path,
    revision: u64,
    action: Inspect,
) -> Result<Inspection, ChatError> {
    safe_root(root)?;
    match action {
        Inspect::Files => directory_names(root),
        Inspect::Changes => git(root, None),
        Inspect::Diff { path } => git(root, Some(&path)),
        Inspect::Preview { patch } => Proposal::prepare(root, revision, &patch)?.preview(),
    }
}

#[cfg(test)]
mod tests;
