//! Build a fresh, bounded directory snapshot for each request. The file
//! readers and the symbol index share the same exclusions and identities.
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use ignore::WalkBuilder;
use sha2::{Digest, Sha256};

use kipivo_security::paths::{MAX_FILE_BYTES, is_blocked_name};

pub(super) mod browse;

pub const MAX_ENTRIES: usize = 25_000;
pub const MAX_SCAN_BYTES: u64 = 96 << 20;
const MAX_DEPTH: usize = 64;

// The small search fixture runs on the calling thread (no parallel readers).
#[cfg(test)]
thread_local! {
    pub(crate) static SCANS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    pub(crate) static READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

pub fn component(part: &str) -> bool {
    !part.is_empty()
        && !part.starts_with('.')
        && !part.ends_with([' ', '.'])
        && !part.contains(['\\', ':'])
        && !part.chars().any(char::is_control)
        && !part.eq_ignore_ascii_case("vendor")
        && !is_blocked_name(part)
}

pub fn allowed(path: &str) -> bool {
    path.len() <= 1024 && path.split('/').all(component)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    pub size: u64,
    modified: SystemTime,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
    #[cfg(windows)]
    identity: (u64, u64),
}

fn stamp(meta: &Metadata, #[cfg(windows)] file: &File) -> Option<Stamp> {
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return None;
        }
        (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
    };
    #[cfg(windows)]
    let identity = {
        let info = winapi_util::file::information(file).ok()?;
        if info.number_of_links() != 1 {
            return None;
        }
        (info.volume_serial_number(), info.file_index())
    };
    Some(Stamp {
        size: meta.len(),
        modified: meta.modified().ok()?,
        identity,
    })
}

fn file_stamp(file: &File) -> Option<Stamp> {
    stamp(
        &file.metadata().ok()?,
        #[cfg(windows)]
        file,
    )
}

#[cfg(unix)]
fn directory(root: &Path, path: &str) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    let flags = OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::RDONLY | OFlags::DIRECTORY;
    let mut dir = open(root, flags, Mode::empty())?;
    if !path.is_empty() {
        for part in path.split('/') {
            dir = openat(&dir, part, flags, Mode::empty())?;
        }
    }
    Ok(dir.into())
}

#[cfg(unix)]
fn open(root: &Path, path: &str) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, openat};
    let flags = OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::RDONLY | OFlags::NONBLOCK;
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
    let dir = directory(root, parent)?;
    Ok(openat(&dir, name, flags, Mode::empty())?.into())
}

#[cfg(windows)]
fn open(root: &Path, path: &str) -> io::Result<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    const REPARSE_POINT: u32 = 0x400;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let mut p = root.to_path_buf();
    for part in path.split('/') {
        p.push(part);
        if fs::symlink_metadata(&p)?.file_attributes() & REPARSE_POINT != 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
    }
    let file = File::options()
        .read(true)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(&p)?;
    if file.metadata()?.file_attributes() & REPARSE_POINT != 0
        || !fs::canonicalize(&p)?.starts_with(root)
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

pub struct Entry {
    pub path: String,
    pub stamp: Stamp,
}

impl Entry {
    pub fn resolve(root: &Path, path: &str) -> Option<Self> {
        if !allowed(path) {
            return None;
        }
        #[cfg(unix)]
        let stamp = stamp(&fs::symlink_metadata(root.join(path)).ok()?)?;
        #[cfg(windows)]
        let stamp = file_stamp(&open(root, path).ok()?)?;
        Some(Self {
            path: path.into(),
            stamp,
        })
    }

    // Never trust the walker to authorize a read. Reopen without following
    // links and reject files changed between listing and consumption.
    pub fn source(&self, root: &Path) -> Option<String> {
        #[cfg(test)]
        READS.set(READS.get() + 1);
        if self.stamp.size > MAX_FILE_BYTES {
            return None;
        }
        let mut file = open(root, &self.path).ok()?;
        if file_stamp(&file)? != self.stamp {
            return None;
        }
        let mut text = String::new();
        (&mut file)
            .take(MAX_FILE_BYTES + 1)
            .read_to_string(&mut text)
            .ok()?;
        if text.len() as u64 != self.stamp.size
            || text.contains('\0')
            || file_stamp(&file)? != self.stamp
        {
            return None;
        }
        Some(text)
    }
}

pub fn digest(text: &str) -> String {
    digest_hex(&Sha256::digest(text.as_bytes()))
}

fn digest_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in bytes {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

// Overlap cold file opens while consuming results in deterministic path order.
// Rendezvous channels hold no queue: each worker can own at most one extra
// source. Finishing a page immediately drops receivers and stops readers.
pub fn read_ordered<'a, T>(
    root: &Path,
    entries: &[&'a Entry],
    consume: impl FnOnce(&mut dyn Iterator<Item = (&'a Entry, Option<String>)>) -> T,
) -> T {
    const WORKERS: usize = 4;
    if entries.len() < 32 {
        return consume(&mut entries.iter().map(|&e| (e, e.source(root))));
    }
    std::thread::scope(|scope| {
        let mut readers = Vec::with_capacity(WORKERS);
        for worker in 0..WORKERS {
            let (send, receive) = std::sync::mpsc::sync_channel(0);
            scope.spawn(move || {
                for e in entries.iter().skip(worker).step_by(WORKERS) {
                    if send.send(e.source(root)).is_err() {
                        break;
                    }
                }
            });
            readers.push(receive);
        }
        consume(
            &mut entries
                .iter()
                .enumerate()
                .map(|(i, &e)| (e, readers[i % WORKERS].recv().unwrap_or_default())),
        )
    })
}

pub struct Catalog {
    pub files: Vec<Entry>,
    pub limited: bool,
}

impl Catalog {
    pub fn scan(root: &Path, include_ignored: bool) -> Self {
        #[cfg(test)]
        SCANS.set(SCANS.get() + 1);
        let mut files = Vec::new();
        let mut limited = false;
        let walk = WalkBuilder::new(root)
            .standard_filters(!include_ignored)
            .parents(false)
            .git_global(false)
            .require_git(false)
            .follow_links(false)
            .max_depth(Some(MAX_DEPTH))
            .sort_by_file_path(Ord::cmp)
            .filter_entry(|e| e.depth() == 0 || e.file_name().to_str().is_some_and(component))
            .build();
        for (i, result) in walk.enumerate() {
            if i > MAX_ENTRIES {
                limited = true;
                break;
            }
            let Ok(item) = result else {
                limited = true;
                continue;
            };
            if !item.file_type().is_some_and(|kind| kind.is_file()) {
                limited |= item.depth() == MAX_DEPTH;
                continue;
            }
            let Some(path) = relative(root, item.into_path()) else {
                continue;
            };
            if let Some(entry) = Entry::resolve(root, &path) {
                files.push(entry);
            }
        }
        files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
        Self { files, limited }
    }
}

fn relative(root: &Path, path: PathBuf) -> Option<String> {
    let name = path.strip_prefix(root).ok()?.to_str()?;
    #[cfg(windows)]
    let name = &name.replace('\\', "/");
    Some(name.into())
}
