//! Bounded UTF-8 project files and atomic replacement of project and profile files.
//! Enforces `kipivo-security` sensitive-path rules, symlink rejection, and SHA-256 optimistic locks.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use kipivo_security::paths::{canonical_root, is_blocked_name};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
const MAX_CUSTOM_INSTRUCTIONS: usize = 4000;

#[derive(Debug, Serialize, Deserialize)]
pub struct FileSnapshot {
    pub path: String,
    pub text: String,
    pub sha256: String,
    pub bytes: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WriteResult {
    pub path: String,
    pub sha256: String,
    pub bytes: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSettings {
    #[serde(default = "default_system")]
    pub locale: String,
    #[serde(default = "default_system")]
    pub theme: String,
    #[serde(default)]
    pub default_source: String,
    #[serde(default = "default_send_key")]
    pub send_key: String,
    #[serde(default)]
    pub expand_tools: bool,
    #[serde(default)]
    pub terminal_shell: String,
    #[serde(default = "default_font_size")]
    pub terminal_font_size: i32,
    #[serde(default)]
    pub custom_instructions: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub command_search_dirs: Vec<String>,
    #[serde(default)]
    pub updated_at: i64,
}

/// Only fields provided by this command change. The store merges them under
/// its write transaction, including updates made by another CLI process.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPatch {
    pub locale: Option<String>,
    pub theme: Option<String>,
    pub default_source: Option<String>,
    pub custom_instructions: Option<String>,
}

fn default_system() -> String {
    "system".into()
}

fn default_send_key() -> String {
    "enter".into()
}

fn default_font_size() -> i32 {
    12
}

impl Default for UserSettings {
    fn default() -> Self {
        Self {
            locale: default_system(),
            theme: default_system(),
            default_source: String::new(),
            send_key: default_send_key(),
            expand_tools: false,
            terminal_shell: String::new(),
            terminal_font_size: default_font_size(),
            custom_instructions: String::new(),
            command_search_dirs: Vec::new(),
            updated_at: 0,
        }
    }
}

impl UserSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.locale.as_str(), "system" | "en" | "zh-CN") {
            return Err("invalid locale".into());
        }
        if !matches!(self.theme.as_str(), "system" | "light" | "dark") {
            return Err("invalid theme".into());
        }
        if !matches!(self.send_key.as_str(), "enter" | "mod+enter") {
            return Err("invalid sendKey".into());
        }
        if !(10..=24).contains(&self.terminal_font_size) {
            return Err("invalid terminalFontSize".into());
        }
        if self.custom_instructions.chars().count() > MAX_CUSTOM_INSTRUCTIONS {
            return Err("customInstructions too long".into());
        }
        for ch in self.custom_instructions.chars() {
            let code = ch as u32;
            if (code < 0x20 && !matches!(ch, '\t' | '\n' | '\r')) || code == 0x7f {
                return Err("customInstructions contains control characters".into());
            }
        }
        Ok(())
    }
}

fn resolve_safe_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.is_empty()
        || relative.len() > 1024
        || relative.starts_with('/')
        || relative.contains(['\0', '\\'])
    {
        return Err("invalid relative path".into());
    }
    let root_canon = canonical_root(root.to_str().ok_or("invalid root")?)?;
    let mut current = root_canon.clone();
    let rel = Path::new(relative);
    let mut count = 0usize;
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                let name = seg.to_str().ok_or("non-utf8 path segment")?;
                if is_blocked_name(name) {
                    return Err("path blocked by security policy".into());
                }
                current.push(seg);
                count += 1;
                if let Ok(meta) = fs::symlink_metadata(&current)
                    && meta.file_type().is_symlink()
                {
                    return Err("symlinks are not permitted".into());
                }
            }
            _ => return Err("invalid path component".into()),
        }
    }
    if count == 0 || !current.starts_with(&root_canon) {
        return Err("path escapes project root".into());
    }
    Ok(current)
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn read_project_file(root: &Path, relative: &str) -> Result<FileSnapshot, String> {
    read_existing(root, relative)?.ok_or_else(|| "file not found".into())
}

/// Only a missing path is a new file. Never treat a failed or partial read as
/// permission to replace an existing file without a recoverable snapshot.
pub(crate) fn read_existing(root: &Path, relative: &str) -> Result<Option<FileSnapshot>, String> {
    let target = resolve_safe_path(root, relative)?;
    let Some(text) = read_bounded(&target, MAX_FILE_BYTES)? else {
        return Ok(None);
    };
    if text.as_bytes().contains(&0) {
        return Err("file is binary".into());
    }
    Ok(Some(FileSnapshot {
        path: relative.to_string(),
        sha256: sha256_hex(text.as_bytes()),
        bytes: text.len(),
        text,
    }))
}

pub(crate) fn validate_file_text(text: &str) -> Result<(), String> {
    if text.len() > MAX_FILE_BYTES || text.as_bytes().contains(&0) {
        return Err("content exceeds size limit or contains NUL".into());
    }
    Ok(())
}

pub(crate) fn write_project_file(
    root: &Path,
    relative: &str,
    text: &str,
    expected_sha256: Option<&str>,
) -> Result<WriteResult, String> {
    validate_file_text(text)?;
    let target = resolve_safe_path(root, relative)?;
    if let Some(expected) = expected_sha256 {
        let current = read_existing(root, relative)?;
        if current.as_ref().map_or("", |file| &file.sha256) != expected {
            return Err("conflict: file changed since last read".into());
        }
    }
    let parent = target.parent().ok_or("missing parent directory")?;
    fs::create_dir_all(parent).map_err(|_| "cannot create parent directory".to_string())?;
    let create_only = expected_sha256 == Some("");
    persist(&target, text.as_bytes(), false, create_only).map_err(|err| {
        if create_only && err.kind() == io::ErrorKind::AlreadyExists {
            "conflict: file created since last read"
        } else {
            "cannot commit atomic write"
        }
    })?;
    Ok(WriteResult {
        path: relative.to_string(),
        sha256: sha256_hex(text.as_bytes()),
        bytes: text.len(),
    })
}

pub(crate) fn remove_project_file(
    root: &Path,
    relative: &str,
    expected_sha256: &str,
) -> Result<(), String> {
    let target = resolve_safe_path(root, relative)?;
    if read_project_file(root, relative)?.sha256 != expected_sha256 {
        return Err("conflict: file changed since last write".into());
    }
    fs::remove_file(&target).map_err(|_| "cannot remove file".to_string())
}

pub(crate) fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("cannot create data dir: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("cannot set data dir permissions: {e}"))?;
    }
    Ok(())
}

pub(crate) fn ensure_private_file_mode(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("cannot set file permissions: {e}"))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

pub(crate) fn read_bounded(path: &Path, limit: usize) -> Result<Option<String>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("cannot stat file".into()),
    };
    if !meta.is_file() {
        return Err("refusing to read non-regular file or symlink".into());
    }
    if meta.len() > limit as u64 {
        return Err("file exceeds size limit".into());
    }
    let mut contents = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .and_then(|f| f.take(limit as u64 + 1).read_to_end(&mut contents))
        .map_err(|_| "cannot read file")?;
    if contents.len() > limit {
        return Err("file exceeds size limit".into());
    }
    String::from_utf8(contents)
        .map(Some)
        .map_err(|_| "file is not valid UTF-8".into())
}

pub(crate) fn write_atomic_private(target: &Path, bytes: &[u8]) -> Result<(), String> {
    persist(target, bytes, true, false).map_err(|_| "cannot replace profile file".into())
}

/// Concurrent servers sharing a profile must converge on the same token.
pub(crate) fn create_private(target: &Path, bytes: &[u8]) -> Result<bool, String> {
    match persist(target, bytes, true, true) {
        Ok(()) => Ok(true),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(_) => Err("cannot create profile file".into()),
    }
}

fn persist(target: &Path, bytes: &[u8], private: bool, create_only: bool) -> io::Result<()> {
    let parent = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(".kipivo-tmp-");
    #[cfg(unix)]
    if !private {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    #[cfg(not(unix))]
    let _ = private;
    let mut tmp = builder.tempfile_in(parent)?;
    #[cfg(unix)]
    if !private && let Ok(meta) = fs::symlink_metadata(target) {
        use std::os::unix::fs::PermissionsExt;
        // Atomic replacement must preserve the executable bit of a script.
        tmp.as_file().set_permissions(fs::Permissions::from_mode(
            meta.permissions().mode() & 0o777,
        ))?;
    }
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    if create_only {
        tmp.persist_noclobber(target)?;
    } else {
        tmp.persist(target)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_sensitive_paths_and_optimistic_sha256_lock() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        assert!(write_project_file(root, ".env", "SECRET=1", None).is_err());
        assert!(write_project_file(root, "../escape.txt", "x", None).is_err());

        let w1 = write_project_file(root, "src/hello.txt", "hello\n", None).unwrap();
        let snap = read_project_file(root, "src/hello.txt").unwrap();
        assert_eq!(snap.sha256, w1.sha256);
        assert_eq!(snap.text, "hello\n");

        // Wrong expected_sha256 fails with conflict.
        assert!(
            write_project_file(root, "src/hello.txt", "world\n", Some("deadbeef"))
                .unwrap_err()
                .contains("conflict")
        );
        // Matching expected_sha256 succeeds.
        let w2 = write_project_file(root, "src/hello.txt", "world\n", Some(&snap.sha256)).unwrap();
        assert_ne!(w2.sha256, w1.sha256);
    }

    #[test]
    fn remove_project_file_enforces_safe_paths() {
        let base = tempfile::tempdir().unwrap();
        let base = base.path();
        let project = base.join("project");
        let root = project.as_path();
        fs::create_dir_all(root).unwrap();
        let outside = base.join("outside.txt");
        fs::write(&outside, "keep me").unwrap();

        write_project_file(root, "src/temp.txt", "bye\n", None).unwrap();
        let hash = sha256_hex(b"bye\n");
        assert!(remove_project_file(root, "src/temp.txt", "old").is_err());
        remove_project_file(root, "src/temp.txt", &hash).unwrap();
        assert!(!root.join("src/temp.txt").exists());

        fs::write(root.join(".env"), "SECRET=1").unwrap();
        assert!(remove_project_file(root, ".env", &hash).is_err());
        assert!(root.join(".env").exists());

        assert!(remove_project_file(root, "../outside.txt", &hash).is_err());
        assert!(outside.exists());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link.txt")).unwrap();
            assert!(remove_project_file(root, "link.txt", &hash).is_err());
            assert!(outside.exists());
        }
    }
}
