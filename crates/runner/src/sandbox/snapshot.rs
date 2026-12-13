//! Materialize only selected regular files. Commands never receive the source directory,
//! its Git administrative files, or links into another binding.
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::{files, worktree::resolve_confined_path};

const MAX_ENTRIES: usize = 20_000;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DEPTH: usize = 64;

#[derive(PartialEq)]
enum Entry {
    Directory,
    File { content: Vec<u8>, executable: bool },
}

#[derive(Default, PartialEq)]
pub(super) struct Snapshot {
    entries: BTreeMap<PathBuf, Entry>,
    size: u64,
}

fn readable(path: &Path) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() && (!meta.is_file() || files::shared(&meta)) {
        return Err(io::Error::other("unsupported sandbox entry"));
    }
    Ok(meta)
}

impl Snapshot {
    pub(super) fn capture(root: &Path, output: bool) -> io::Result<Self> {
        if !readable(root)?.is_dir() {
            return Err(io::Error::other("invalid sandbox root"));
        }
        let mut snapshot = Self::default();
        snapshot.visit(root, Path::new(""), output)?;
        Ok(snapshot)
    }

    fn visit(&mut self, root: &Path, dir: &Path, output: bool) -> io::Result<()> {
        if dir.components().count() > MAX_DEPTH {
            return Err(io::Error::other("sandbox directory too deep"));
        }
        for path in files::entries(root, &root.join(dir))? {
            let rel = path
                .strip_prefix(root)
                .map_err(io::Error::other)?
                .to_path_buf();
            if files::protected(&rel) {
                if output {
                    return Err(io::Error::other("Unsupported sandbox output path"));
                }
                continue;
            }
            let meta = match readable(&path) {
                Err(_) if !output => continue,
                other => other?,
            };
            if self.entries.len() >= MAX_ENTRIES || rel.to_str().is_none() {
                return Err(io::Error::other(
                    "sandbox file count or path limit exceeded",
                ));
            }
            if meta.is_dir() {
                self.entries.insert(rel.clone(), Entry::Directory);
                self.visit(root, &rel, output)?;
            } else {
                let content = files::read(root, &path, MAX_BYTES - self.size)?;
                self.size += content.len() as u64;
                #[cfg(unix)]
                let executable = {
                    use std::os::unix::fs::PermissionsExt;
                    meta.permissions().mode() & 0o111 != 0
                };
                #[cfg(not(unix))]
                let executable = false;
                self.entries.insert(
                    rel,
                    Entry::File {
                        content,
                        executable,
                    },
                );
            }
        }
        Ok(())
    }

    pub(super) fn preview(&self, paths: bool) -> serde_json::Value {
        let files = self
            .entries
            .values()
            .filter(|e| matches!(e, Entry::File { .. }))
            .count();
        let mut result = serde_json::json!({
            "files":files,"directories":self.entries.len() - files,"bytes":self.size,
            "maxEntries":MAX_ENTRIES, "maxBytes":MAX_BYTES, "maxDepth":MAX_DEPTH,
            "uploaded":false
        });
        if paths {
            result["paths"] = serde_json::json!(self.entries.keys().collect::<Vec<_>>());
        }
        result
    }

    pub(super) fn archive(&self) -> io::Result<Vec<u8>> {
        let mut tar = tar::Builder::new(Vec::new());
        for (path, entry) in &self.entries {
            let mut header = tar::Header::new_gnu();
            let bytes: &[u8] = match entry {
                Entry::Directory => {
                    header.set_entry_type(tar::EntryType::Directory);
                    header.set_mode(0o700);
                    &[]
                }
                Entry::File {
                    content,
                    executable,
                } => {
                    header.set_entry_type(tar::EntryType::Regular);
                    header.set_mode(if *executable { 0o700 } else { 0o600 });
                    content
                }
            };
            header.set_size(bytes.len() as u64);
            tar.append_data(&mut header, path, bytes)?;
        }
        tar.into_inner()
    }

    // Never unpack an untrusted archive into a host directory. Accept only bounded
    // regular files and directories with relative, normalized paths.
    pub(super) fn from_archive(bytes: &[u8]) -> io::Result<Self> {
        use std::io::Read;
        use std::path::Component;
        if !bytes.ends_with(&[0; 1024]) {
            return Err(io::Error::other("Incomplete sandbox output"));
        }
        let mut snapshot = Self::default();
        for item in tar::Archive::new(bytes).entries()? {
            let mut item = item?;
            let mut path = PathBuf::new();
            for component in item.path()?.components() {
                match component {
                    Component::CurDir => (),
                    Component::Normal(name) => path.push(name),
                    _ => return Err(io::Error::other("Invalid path in sandbox output")),
                }
            }
            let kind = item.header().entry_type();
            if path.as_os_str().is_empty() && kind.is_dir() {
                continue;
            }
            if path.as_os_str().is_empty()
                || path.to_str().is_none()
                || path.components().count() > MAX_DEPTH
                || snapshot.entries.len() >= MAX_ENTRIES
                || files::protected(&path)
                || snapshot.entries.contains_key(&path)
            {
                return Err(io::Error::other("Unsupported sandbox output path"));
            }
            let entry = if kind.is_dir() {
                Entry::Directory
            } else if kind.is_file() {
                let executable = item.header().mode()? & 0o111 != 0;
                if item.size() > MAX_BYTES - snapshot.size {
                    return Err(io::Error::other("Sandbox output exceeds 64 MiB"));
                }
                let mut content = Vec::new();
                item.read_to_end(&mut content)?;
                snapshot.size += content.len() as u64;
                Entry::File {
                    content,
                    executable,
                }
            } else {
                return Err(io::Error::other("Unsupported sandbox output type"));
            };
            snapshot.entries.insert(path, entry);
        }
        Ok(snapshot)
    }

    pub(super) fn materialize(&self, dest: &Path) -> io::Result<()> {
        for (path, entry) in &self.entries {
            write_entry(dest, &dest.join(path), entry)?;
        }
        Ok(())
    }

    /// Validate every destination before the first change. Never recursively remove a
    /// directory: it may contain excluded files or a new file created by the user.
    pub(super) fn apply(&self, original: &Self, root: &Path) -> io::Result<()> {
        if original == self {
            return Ok(());
        }
        if &Self::capture(root, false)? != original {
            return Err(io::Error::other("sandbox target changed during execution"));
        }
        for (rel, entry) in &self.entries {
            if let Some(old) = original.entries.get(rel) {
                if std::mem::discriminant(entry) != std::mem::discriminant(old) {
                    return Err(io::Error::other("unsupported sandbox file type change"));
                }
            } else {
                let dest =
                    resolve_confined_path(root, rel.to_str().unwrap()).map_err(io::Error::other)?;
                if dest.try_exists()? {
                    return Err(io::Error::other(
                        "sandbox path conflicts with excluded entry",
                    ));
                }
            }
        }
        for (rel, entry) in &self.entries {
            if original.entries.get(rel) != Some(entry) {
                write_entry(root, &root.join(rel), entry)?;
            }
        }
        for (rel, entry) in original.entries.iter().rev() {
            if !self.entries.contains_key(rel) {
                match entry {
                    Entry::Directory => match files::remove(root, &root.join(rel), true) {
                        Err(e) if e.kind() == io::ErrorKind::DirectoryNotEmpty => (),
                        other => other?,
                    },
                    Entry::File { .. } => files::remove(root, &root.join(rel), false)?,
                }
            }
        }
        Ok(())
    }
}

fn write_entry(root: &Path, path: &Path, entry: &Entry) -> io::Result<()> {
    match entry {
        Entry::Directory => files::create_directory(root, path),
        Entry::File {
            content,
            executable,
        } => files::replace(root, path, content, Some(*executable)),
    }
}
