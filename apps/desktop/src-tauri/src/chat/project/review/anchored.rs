//! Keep the directory handle through staging and rename. Never follow a replaced ancestor.
use super::{ChatError, STALE};
use rustix::fs::{AtFlags, CWD, Mode, OFlags, openat, renameat, statat, unlinkat};
use std::{fs::File, os::unix::fs::MetadataExt, path::Path, time::SystemTime};

fn parent<'a>(root: &Path, path: &'a str) -> Result<(File, &'a str), ChatError> {
    let flags = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY;
    let mut dir = openat(CWD, "/", flags, Mode::empty()).map_err(|_| STALE)?;
    let (prefix, name) = path.rsplit_once('/').unwrap_or(("", path));
    for component in root.iter().skip(1).chain(Path::new(prefix).iter()) {
        dir = openat(dir, component, flags, Mode::empty()).map_err(|_| STALE)?;
    }
    Ok((dir.into(), name))
}

pub(super) fn open(root: &Path, path: &str) -> Result<File, ChatError> {
    let (dir, name) = parent(root, path)?;
    let flags = OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY | OFlags::NONBLOCK;
    openat(dir, name, flags, Mode::empty())
        .map(File::from)
        .map_err(|_| STALE)
}

pub(super) fn replace(
    root: &Path,
    path: &str,
    stage: impl FnOnce(&File) -> Result<(), ChatError>,
) -> Result<(), ChatError> {
    let (dir, name) = parent(root, path)?;
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|_| STALE)?;
    let tmp = format!(".kipivo-{}", stamp.as_nanos());
    let flags = OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let file =
        File::from(openat(&dir, tmp.as_str(), flags, Mode::RUSR | Mode::WUSR).map_err(|_| STALE)?);
    let result = stage(&file).and_then(|()| {
        let location = parent(root, path)?.0.metadata().map_err(|_| STALE)?;
        let opened = dir.metadata().map_err(|_| STALE)?;
        let entry = statat(&dir, tmp.as_str(), AtFlags::SYMLINK_NOFOLLOW).map_err(|_| STALE)?;
        if (location.dev(), location.ino()) != (opened.dev(), opened.ino())
            || entry.st_ino != file.metadata().map_err(|_| STALE)?.ino()
            || entry.st_nlink != 1
        {
            return Err(STALE);
        }
        renameat(&dir, tmp.as_str(), &dir, name).map_err(|_| STALE)
    });
    if result.is_err() {
        let _ = unlinkat(dir, tmp.as_str(), AtFlags::empty());
    }
    result
}
