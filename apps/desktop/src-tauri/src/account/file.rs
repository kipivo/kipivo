//! Desktop sessions live under a private directory in the current user's home.
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};

use super::{AccountError, MAX_TOKEN_LEN, PENDING, Result, Slot};
use crate::private_fs::{
    PRIVATE_MODE_MASK, PROFILE_MODE_MASK, ensure_dir, lock_file, open_private_file, write_atomic,
};

pub(super) fn sessions(root: &Path) -> Result<PathBuf> {
    ensure_dir(root, PROFILE_MODE_MASK, false).map_err(|_| AccountError::Storage)?;
    let directory = root.join("sessions");
    ensure_dir(&directory, PRIVATE_MODE_MASK, false).map_err(|_| AccountError::Storage)?;
    Ok(directory)
}

pub(super) fn lock_store(directory: &Path) -> Result<File> {
    lock_file(&directory.join(".lock")).map_err(|_| AccountError::Storage)
}

pub(super) struct SessionFile {
    directory: PathBuf,
    path: PathBuf,
}

impl SessionFile {
    pub(super) fn new(directory: PathBuf, origin: &str) -> Result<Self> {
        // Use only canonical origins from the native site policy. The filename never
        // includes the renderer's input or URL path, query, credentials or fragment.
        let url = tauri::Url::parse(origin).map_err(|_| AccountError::Config)?;
        if !matches!(url.scheme(), "http" | "https") || url.origin().ascii_serialization() != origin
        {
            return Err(AccountError::Config);
        }
        let host = url
            .host_str()
            .ok_or(AccountError::Config)?
            .replace(':', "_");
        let port = url.port_or_known_default().ok_or(AccountError::Config)?;
        let path = directory.join(format!("{}-{host}-{port}.token", url.scheme()));
        Ok(Self { directory, path })
    }
}

impl Slot for SessionFile {
    fn read(&mut self) -> Result<Option<String>> {
        let Some(file) =
            open_private_file(&self.path, false, None).map_err(|_| AccountError::Storage)?
        else {
            return Ok(None);
        };
        let mut value = String::new();
        file.take((MAX_TOKEN_LEN + PENDING.len() + 1) as u64)
            .read_to_string(&mut value)
            .map_err(|_| AccountError::Storage)?;
        super::validate(value.strip_prefix(PENDING).unwrap_or(&value))?;
        Ok(Some(value))
    }

    fn write(&mut self, value: &str) -> Result<()> {
        // Replace in the same directory so a crash cannot leave a truncated session.
        write_atomic(&self.directory, &self.path, value.as_bytes())
            .map_err(|_| AccountError::Storage)
    }

    fn clear(&mut self) -> Result<()> {
        fs::remove_file(&self.path).map_err(|_| AccountError::Storage)
    }
}
