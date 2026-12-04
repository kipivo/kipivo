mod snapshot;

#[cfg(test)]
mod tests;

use anyhow::{Context, Result, ensure};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::state::{Binding, ProjectKind};

pub(crate) use snapshot::DirectorySnapshot;

const MAX_CHECKS_CONFIG_BYTES: u64 = 256 * 1024;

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

#[derive(Clone, Debug)]
pub(crate) struct DirectoryDiff {
    pub(crate) changed_files: Vec<String>,
    pub(crate) diff: String,
    pub(crate) truncated: bool,
}
