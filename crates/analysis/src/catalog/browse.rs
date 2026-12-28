//! Bounded metadata-only views. Unlike the search catalog, browsing includes
//! empty directories and ordinary ignored files, and never parses a document.
use super::{MAX_ENTRIES, allowed, component};
use crate::search::PAGE_SIZE;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io;
use std::path::Path;

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Request {
    path: String,
    offset: usize,
    cursor: String,
}

#[derive(Serialize)]
struct Item {
    path: String,
    directory: bool,
    modified: i64,
}

#[derive(Serialize, Default)]
struct Page {
    entries: Vec<Item>,
    more: bool,
    limited: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    cursor: String,
    reset: bool,
}

// Bind a continuation to the sort keys already consumed, including raw
// candidates the host may subsequently filter. Never read file contents.
fn prefix_cursor(entries: &[Item], recent: bool) -> String {
    let mut hash = Sha256::new();
    hash.update([u8::from(recent)]);
    for item in entries {
        hash.update(item.path.as_bytes());
        hash.update([0, u8::from(item.directory)]);
        if recent {
            hash.update(item.modified.to_be_bytes());
        }
    }
    super::digest_hex(&hash.finalize())
}

pub(crate) fn execute(root: &Path, op: &str, input: &str) -> Result<Vec<u8>, String> {
    let Request {
        path,
        offset,
        cursor,
    } = serde_json::from_str(input).map_err(|_| "invalid listing")?;
    if (offset == 0 && !cursor.is_empty())
        || (offset > 0
            && (cursor.len() != 64
                || !cursor
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())))
    {
        return Err("invalid listing cursor".into());
    }
    let recent = op == "recent_files";
    if offset >= MAX_ENTRIES || (!path.is_empty() && (recent || !allowed(&path))) {
        return Err("invalid directory".into());
    }
    let mut scan = Listing {
        recent,
        remaining: MAX_ENTRIES,
        pending: VecDeque::new(),
        page: Page::default(),
    };
    scan.visit(root, &path)
        .map_err(|_| "directory unavailable")?;
    while scan.remaining > 0
        && let Some(next) = scan.pending.pop_front()
    {
        if scan.visit(root, &next).is_err() {
            scan.page.limited = true;
        }
    }
    serde_json::to_vec(&scan.finish(offset, &cursor)).map_err(|_| "cannot encode listing".into())
}

struct Listing {
    recent: bool,
    remaining: usize,
    pending: VecDeque<String>,
    page: Page,
}

impl Listing {
    // Charge every directory entry (including excluded and non-UTF-8
    // names) to the same traversal budget before inspecting metadata.
    fn entry(
        &mut self,
        parent: &str,
        name: Option<&str>,
        stat: impl FnOnce(&str) -> Option<(bool, i64)>,
    ) {
        self.remaining -= 1;
        let Some(name) = name.filter(|s| component(s)) else {
            return;
        };
        let path = if parent.is_empty() {
            name.to_owned()
        } else {
            format!("{parent}/{name}")
        };
        if path.len() > 1024 {
            return;
        }
        let Some((directory, modified)) = stat(&path) else {
            return;
        };
        if directory && self.recent {
            self.pending.push_back(path);
        } else {
            self.page.entries.push(Item {
                path,
                directory,
                modified,
            });
        }
    }

    fn finish(mut self, mut offset: usize, cursor: &str) -> Page {
        let order = |a: &Item, b: &Item| {
            if self.recent {
                b.modified.cmp(&a.modified)
            } else {
                b.directory.cmp(&a.directory)
            }
            .then_with(|| a.path.cmp(&b.path))
        };
        let entries = &mut self.page.entries;
        self.page.limited |= self.remaining == 0;
        let end = offset + PAGE_SIZE;
        if entries.len() > end {
            entries.select_nth_unstable_by(end, order);
            entries.truncate(end);
            self.page.more = true;
        }
        entries.sort_unstable_by(order);
        if !cursor.is_empty()
            && (offset > entries.len() || prefix_cursor(&entries[..offset], self.recent) != cursor)
        {
            self.page.reset = true;
            self.page.more = entries.len() > PAGE_SIZE;
            entries.truncate(PAGE_SIZE);
            offset = 0;
        }
        if self.page.more {
            self.page.cursor = prefix_cursor(entries, self.recent);
        }
        entries.drain(..offset.min(entries.len()));
        self.page
    }

    #[cfg(unix)]
    fn visit(&mut self, root: &Path, parent: &str) -> io::Result<()> {
        use rustix::fs::{AtFlags, Dir, FileType, statat};
        let dir = super::directory(root, parent)?;
        for entry in Dir::read_from(&dir)? {
            if self.remaining == 0 {
                break;
            }
            let entry = entry?;
            let name = entry.file_name();
            if matches!(name.to_bytes(), b"." | b"..") {
                continue;
            }
            self.entry(parent, name.to_str().ok(), |_| {
                let stat = statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW).ok()?;
                let directory = match FileType::from_raw_mode(stat.st_mode) {
                    FileType::Directory => true,
                    FileType::RegularFile if stat.st_nlink == 1 => false,
                    _ => return None,
                };
                let ms =
                    i128::from(stat.st_mtime) * 1000 + i128::from(stat.st_mtime_nsec) / 1_000_000;
                Some((directory, i64::try_from(ms).ok()?))
            });
        }
        Ok(())
    }

    #[cfg(windows)]
    fn visit(&mut self, root: &Path, parent: &str) -> io::Result<()> {
        use std::fs::{self, File};
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        // Pin the branch while enumerating. Do not follow junctions or allow
        // directory renames between validating each component and read_dir.
        const FILE_READ_ATTRIBUTES: u32 = 0x80;
        const SHARE_READ_WRITE: u32 = 0x03;
        const BACKUP_SEMANTICS: u32 = 0x0200_0000;
        const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        const REPARSE: u32 = 0x400;
        let mut pins = Vec::new();
        let mut path = root.to_path_buf();
        for part in std::iter::once("").chain(parent.split('/').filter(|s| !s.is_empty())) {
            if !part.is_empty() {
                path.push(part);
            }
            let handle = File::options()
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(SHARE_READ_WRITE)
                .custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT)
                .open(&path)?;
            let meta = handle.metadata()?;
            if !meta.is_dir() || meta.file_attributes() & REPARSE != 0 {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            pins.push(handle);
        }
        for item in fs::read_dir(path)? {
            if self.remaining == 0 {
                break;
            }
            let item = item?;
            self.entry(parent, item.file_name().to_str(), |relative| {
                let meta = item.metadata().ok()?;
                if meta.file_attributes() & REPARSE != 0 {
                    return None;
                }
                if !meta.is_dir() {
                    super::Entry::resolve(root, relative)?;
                }
                let ms = i64::try_from(meta.last_write_time() / 10_000).ok()? - 11_644_473_600_000;
                Some((meta.is_dir(), ms))
            });
        }
        Ok(())
    }
}
