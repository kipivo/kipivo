use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::state::{Binding, ProjectKind};
use crate::wire::valid_changed_files;

const MAX_SNAPSHOT_FILES: usize = 20_000;
const MAX_HASH_BYTES: u64 = 256 * 1024;
const MAX_TEXT_FILE_BYTES: u64 = 64 * 1024;
const MAX_TEXT_CACHE_BYTES: usize = 4 * 1024 * 1024;
const MAX_CHECKS_CONFIG_BYTES: u64 = 256 * 1024;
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
pub struct DirectoryTarget {
    pub path: PathBuf,
    pub name: String,
}

pub fn inspect_directory(path: &Path) -> Result<DirectoryTarget> {
    let canonical = path.canonicalize().context("directory does not exist")?;
    ensure!(canonical.is_dir(), "path is not a directory");
    let name = canonical
        .file_name()
        .and_then(|value| value.to_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(200).collect::<String>())
        .unwrap_or_else(|| "Folder".into());
    Ok(DirectoryTarget {
        path: canonical,
        name,
    })
}

pub fn verify_directory_binding(binding: &Binding) -> Result<PathBuf> {
    ensure!(
        binding.kind == ProjectKind::Directory,
        "binding is not a local directory"
    );
    let canonical = binding
        .local_path
        .canonicalize()
        .context("bound directory is unavailable")?;
    ensure!(canonical.is_dir(), "bound path is not a directory");
    ensure!(
        canonical == binding.local_path,
        "bound directory path changed"
    );
    Ok(canonical)
}

pub(crate) fn read_checks_config(root: &Path) -> Result<String> {
    let path = root.join(".kipivo.toml");
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => return Err(error.into()),
    };
    if !meta.file_type().is_file() {
        return Ok(String::new());
    }
    ensure!(
        meta.len() <= MAX_CHECKS_CONFIG_BYTES,
        ".kipivo.toml exceeds size limit"
    );
    let mut content = String::new();
    File::open(&path)?
        .take(MAX_CHECKS_CONFIG_BYTES + 1)
        .read_to_string(&mut content)
        .context("invalid UTF-8 in .kipivo.toml")?;
    Ok(content)
}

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

#[derive(Clone, Debug)]
pub(crate) struct DirectoryDiff {
    pub(crate) changed_files: Vec<String>,
    pub(crate) diff: String,
    pub(crate) truncated: bool,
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn snapshot_tracks_added_modified_deleted_and_ignores_node_modules() -> Result<()> {
        let dir = tempdir()?;
        let root = dir.path().canonicalize()?;
        fs::write(root.join("keep.txt"), "hello\nworld\n")?;
        fs::write(root.join("remove.txt"), "gone\n")?;
        fs::create_dir_all(root.join("node_modules/pkg"))?;
        fs::write(root.join("node_modules/pkg/index.js"), "ignored")?;

        let before = DirectorySnapshot::capture(&root)?;

        fs::write(root.join("keep.txt"), "hello\nkipivo\n")?;
        fs::remove_file(root.join("remove.txt"))?;
        fs::write(root.join("added.md"), "# Notes\n")?;
        fs::write(root.join("node_modules/pkg/index.js"), "still ignored")?;

        let after = DirectorySnapshot::capture(&root)?;
        let diff = DirectorySnapshot::diff(&before, &after, 64 * 1024);

        assert!(!diff.truncated);
        assert_eq!(
            diff.changed_files,
            vec!["added.md", "keep.txt", "remove.txt"]
        );
        assert!(diff.diff.contains("+++ b/added.md"));
        assert!(diff.diff.contains("-world\n+kipivo"));
        assert!(diff.diff.contains("--- a/remove.txt"));
        assert!(!diff.diff.contains("node_modules"));
        Ok(())
    }

    #[test]
    fn inspect_directory_accepts_non_git_folder() -> Result<()> {
        let dir = tempdir()?;
        let target = inspect_directory(dir.path())?;
        assert_eq!(target.path, dir.path().canonicalize()?);
        assert!(!target.name.is_empty());
        Ok(())
    }

    #[tokio::test]
    async fn directory_job_runs_without_git_and_reports_file_changes() -> Result<()> {
        use crate::{
            approvals::Approvals,
            executor::{AgentExecutor, Task},
            job::{Job, JobTarget, Outcome},
            process::ProcessError,
            spool::{Events, Spool},
        };
        use std::sync::{Arc, Mutex};
        use tokio_util::sync::CancellationToken;

        struct DirectoryMock;
        impl AgentExecutor for DirectoryMock {
            fn name(&self) -> &'static str {
                "mock"
            }
            fn run(
                &self,
                task: Task,
                _events: Events,
                _permissions: crate::approvals::PermissionPort,
                _cancel: CancellationToken,
            ) -> std::pin::Pin<
                Box<dyn std::future::Future<Output = Result<String, ProcessError>> + Send>,
            > {
                Box::pin(async move {
                    fs::write(task.cwd.join("notes.md"), "before\nafter\n")
                        .map_err(|e| ProcessError::Io(e.into()))?;
                    // Attempt to inject a check command after execution starts — must be ignored.
                    fs::write(
                        task.cwd.join(".kipivo.toml"),
                        "[checks]\nevil = \"false\"\n",
                    )
                    .map_err(|e| ProcessError::Io(e.into()))?;
                    Ok("Edited notes.md in plain directory".into())
                })
            }
        }

        let temp = tempdir()?;
        let folder = temp.path().join("plain-folder");
        fs::create_dir(&folder)?;
        let folder = folder.canonicalize()?;
        fs::write(folder.join("notes.md"), "before\n")?;
        fs::write(folder.join(".kipivo.toml"), "[checks]\nok = \"true\"\n")?;

        let run_dir = temp.path().join("run");
        fs::create_dir(&run_dir)?;
        let events = Events {
            spool: Arc::new(Mutex::new(Spool::open(run_dir.join("events.jsonl"))?)),
            ready: Arc::new(tokio::sync::Notify::new()),
            terminal: Default::default(),
        };
        let cancel = CancellationToken::new();
        let run_id = "018f47ca-d1b0-7ec0-81a2-999999999999";
        let job = Job {
            target: JobTarget::Directory {
                path: folder.clone(),
            },
            task: Task {
                cwd: folder.clone(),
                prompt: "Update notes".into(),
                feedback: None,
                model: None,
                attachment_directory: None,
                profile: None,
                isolation_program: None,
                flow_mode: Default::default(),
                inputs: tokio::sync::mpsc::unbounded_channel().1,
            },
            executor: Arc::new(DirectoryMock),
            events,
            permissions: Approvals::default().port(run_id.into(), cancel.clone()),
            file_transport: None,
            run_id: run_id.into(),
            directory: run_dir,
            attachment_ids: vec![],
        };

        let outcome = job.run(cancel).await;
        match outcome {
            Outcome::Ready {
                head,
                checkpoint_sha,
                summary,
                diff,
                checks,
                evidence,
                ..
            } => {
                assert!(head.is_none());
                assert!(checkpoint_sha.is_none());
                assert_eq!(summary, "Edited notes.md in plain directory");
                assert!(diff.contains("+after"));
                assert!(
                    checks.contains("\"name\":\"ok\"") && checks.contains("\"status\":\"passed\"")
                );
                assert!(!checks.contains("evil"));
                assert_eq!(
                    evidence.changed_files,
                    Some(vec![".kipivo.toml".into(), "notes.md".into()])
                );
            }
            other => panic!("expected Ready outcome, got {other:?}"),
        }
        Ok(())
    }
}
