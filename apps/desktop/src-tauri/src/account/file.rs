//! Desktop sessions live under a private directory in the current user's home.
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

use super::{AccountError, MAX_TOKEN_LEN, PENDING, Result, Slot};

enum Entry {
    Profile,
    Sessions,
    File,
}

fn check_access(meta: &Metadata, entry: Entry) -> Result<()> {
    let valid = match entry {
        Entry::Profile | Entry::Sessions => meta.is_dir(),
        Entry::File => meta.is_file(),
    };
    if !valid {
        return Err(AccountError::Storage);
    }
    #[cfg(unix)]
    {
        // Leave an existing profile's other files and permissions alone. Only the
        // owner may change its contents. The sessions subtree is private.
        let forbidden = match entry {
            Entry::Profile => 0o022,
            Entry::Sessions | Entry::File => 0o077,
        };
        if meta.uid() != rustix::process::geteuid().as_raw()
            || meta.mode() & forbidden != 0
            || (matches!(entry, Entry::File) && meta.nlink() != 1)
        {
            return Err(AccountError::Storage);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reject reparse points, including directory junctions.
        if meta.file_attributes() & 0x400 != 0 {
            return Err(AccountError::Storage);
        }
    }
    Ok(())
}

fn ensure_directory(path: &Path, entry: Entry) -> Result<()> {
    #[cfg(unix)]
    let created = fs::DirBuilder::new().mode(0o700).create(path);
    #[cfg(not(unix))]
    let created = fs::create_dir(path);
    if let Err(error) = created
        && error.kind() != ErrorKind::AlreadyExists
    {
        return Err(AccountError::Storage);
    }
    check_access(
        &path.symlink_metadata().map_err(|_| AccountError::Storage)?,
        entry,
    )
}

pub(super) fn sessions(root: &Path) -> Result<PathBuf> {
    ensure_directory(root, Entry::Profile)?;
    let directory = root.join("sessions");
    ensure_directory(&directory, Entry::Sessions)?;
    Ok(directory)
}

fn open(path: &Path, create_lock: bool) -> Result<Option<File>> {
    match path.symlink_metadata() {
        Ok(meta) => check_access(&meta, Entry::File)?,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            if !create_lock {
                return Ok(None);
            }
        }
        Err(_) => return Err(AccountError::Storage),
    }
    let mut options = OpenOptions::new();
    options.read(true).write(create_lock).create(create_lock);
    #[cfg(unix)]
    {
        use rustix::fs::OFlags;
        options
            .mode(0o600)
            .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as _);
    }
    let file = options.open(path).map_err(|_| AccountError::Storage)?;
    check_access(
        &file.metadata().map_err(|_| AccountError::Storage)?,
        Entry::File,
    )?;
    Ok(Some(file))
}

pub(super) fn open_lock(directory: &Path) -> Result<File> {
    open(&directory.join(".lock"), true)?.ok_or(AccountError::Storage)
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
        let Some(file) = open(&self.path, false)? else {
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
        let mut file =
            tempfile::NamedTempFile::new_in(&self.directory).map_err(|_| AccountError::Storage)?;
        file.write_all(value.as_bytes())
            .map_err(|_| AccountError::Storage)?;
        file.as_file()
            .sync_all()
            .map_err(|_| AccountError::Storage)?;
        file.persist(&self.path)
            .map_err(|_| AccountError::Storage)?;
        Ok(())
    }

    fn clear(&mut self) -> Result<()> {
        fs::remove_file(&self.path).map_err(|_| AccountError::Storage)
    }
}
