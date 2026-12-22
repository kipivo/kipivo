//! Shared private directory/file validation, atomic replacement and backoff locking
//! for host-managed desktop state (account sessions, history library, preferences, service IPC).
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::{
    fs::{self, File, Metadata, OpenOptions, TryLockError},
    io::{self, ErrorKind, Write},
    path::Path,
    time::Duration,
};

pub const PROFILE_MODE_MASK: u32 = 0o022;
pub const PRIVATE_MODE_MASK: u32 = 0o077;

pub fn check_dir(path: &Path, forbidden_mode: u32) -> io::Result<()> {
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() {
        return Err(ErrorKind::InvalidData.into());
    }
    #[cfg(unix)]
    {
        if meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & forbidden_mode != 0 {
            return Err(ErrorKind::PermissionDenied.into());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        let _ = forbidden_mode;
        // Reject reparse points, including directory junctions.
        if meta.file_attributes() & 0x400 != 0 {
            return Err(ErrorKind::PermissionDenied.into());
        }
    }
    #[cfg(not(any(unix, windows)))]
    let _ = forbidden_mode;
    Ok(())
}

pub fn ensure_dir(path: &Path, forbidden_mode: u32, recursive: bool) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    builder.mode(0o700);
    if let Err(error) = builder.create(path)
        && error.kind() != ErrorKind::AlreadyExists
    {
        return Err(error);
    }
    check_dir(path, forbidden_mode)
}

pub fn check_private_file(meta: &Metadata, max_bytes: Option<u64>) -> io::Result<()> {
    if !meta.is_file() || max_bytes.is_some_and(|limit| meta.len() > limit) {
        return Err(ErrorKind::InvalidData.into());
    }
    #[cfg(unix)]
    {
        if meta.uid() != rustix::process::geteuid().as_raw()
            || meta.mode() & PRIVATE_MODE_MASK != 0
            || meta.nlink() != 1
        {
            return Err(ErrorKind::PermissionDenied.into());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(ErrorKind::PermissionDenied.into());
        }
    }
    Ok(())
}

pub fn open_private_file(
    path: &Path,
    create_writable: bool,
    max_bytes: Option<u64>,
) -> io::Result<Option<File>> {
    match path.symlink_metadata() {
        Ok(meta) => check_private_file(&meta, max_bytes)?,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            if !create_writable {
                return Ok(None);
            }
        }
        Err(error) => return Err(error),
    }
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(create_writable)
        .create(create_writable);
    #[cfg(unix)]
    {
        use rustix::fs::OFlags;
        options
            .mode(0o600)
            .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as _);
    }
    let file = options.open(path)?;
    check_private_file(&file.metadata()?, max_bytes)?;
    Ok(Some(file))
}

pub fn lock_file(path: &Path) -> io::Result<File> {
    let file =
        open_private_file(path, true, None)?.ok_or_else(|| io::Error::from(ErrorKind::NotFound))?;
    for delay in [5, 10, 20, 40] {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(delay)),
            Err(TryLockError::Error(error)) => return Err(error),
        }
    }
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => Err(ErrorKind::WouldBlock.into()),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

pub fn write_atomic(directory: &Path, target: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(directory)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(target).map_err(|error| error.error)?;
    Ok(())
}
