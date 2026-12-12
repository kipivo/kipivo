//! One path policy for Bot file tools, Git diff and shell snapshots.
#[cfg(unix)]
use rustix::fs::{self as sys, Mode, OFlags};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

pub fn protected(relative: &Path) -> bool {
    relative.components().any(|part| {
        if part == std::path::Component::CurDir {
            return false;
        }
        let name = part.as_os_str().to_string_lossy().to_ascii_lowercase();
        name.starts_with('.')
            || matches!(
                name.as_str(),
                "id_rsa" | "id_ed25519" | "id_ecdsa" | "node_modules" | "target"
            )
            || [
                "secret",
                "credential",
                "private-key",
                "private_key",
                "privatekey",
                "password",
                ".env",
            ]
            .iter()
            .any(|pattern| name.contains(pattern))
            || [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]
                .iter()
                .any(|suffix| name.ends_with(suffix))
    })
}

pub fn shared(meta: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.nlink() > 1
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        false
    }
}

#[cfg(unix)]
fn directory(base: &Path, dir: &Path, create: bool) -> io::Result<File> {
    let flags = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::RDONLY;
    let mut current = sys::open(base, flags, Mode::empty())?;
    let device = sys::fstat(&current)?.st_dev;
    for part in dir
        .strip_prefix(base)
        .map_err(io::Error::other)?
        .components()
    {
        let std::path::Component::Normal(name) = part else {
            return Err(io::Error::other("Unsafe directory component"));
        };
        current = match sys::openat(&current, name, flags, Mode::empty()) {
            Err(rustix::io::Errno::NOENT) if create => {
                sys::mkdirat(&current, name, Mode::RWXU)?;
                sys::openat(&current, name, flags, Mode::empty())?
            }
            other => other?,
        };
        if sys::fstat(&current)?.st_dev != device {
            return Err(io::Error::other("Cross-device directory"));
        }
    }
    Ok(current.into())
}

pub fn entries(base: &Path, dir: &Path) -> io::Result<Vec<PathBuf>> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let mut paths = Vec::new();
        for entry in sys::Dir::read_from(directory(base, dir, false)?)? {
            let entry = entry?;
            let name = entry.file_name().to_bytes();
            if name != b"." && name != b".." {
                paths.push(dir.join(std::ffi::OsStr::from_bytes(name)));
            }
        }
        Ok(paths)
    }
    #[cfg(not(unix))]
    {
        let _ = base;
        fs::read_dir(dir)?
            .map(|item| item.map(|entry| entry.path()))
            .collect()
    }
}

fn open(base: &Path, path: &Path) -> io::Result<File> {
    #[cfg(unix)]
    let file = {
        let dir = directory(
            base,
            path.parent()
                .ok_or_else(|| io::Error::other("Missing directory"))?,
            false,
        )?;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("Missing filename"))?;
        File::from(sys::openat(
            &dir,
            name,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )?)
    };
    #[cfg(not(unix))]
    let file = {
        let _ = base;
        File::open(path)?
    };
    let meta = file.metadata()?;
    if !meta.is_file() || shared(&meta) {
        return Err(io::Error::other("Expected a regular single-link file"));
    }
    Ok(file)
}

pub fn read(base: &Path, path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let mut content = Vec::new();
    open(base, path)?
        .take(limit + 1)
        .read_to_end(&mut content)?;
    if content.len() as u64 > limit {
        return Err(io::Error::other("File read limit exceeded"));
    }
    Ok(content)
}

pub fn text(base: &Path, path: &Path) -> io::Result<String> {
    String::from_utf8(read(base, path, 4 * 1024 * 1024)?).map_err(io::Error::other)
}

pub fn write(base: &Path, path: &Path, content: &str) -> io::Result<()> {
    replace(base, path, content.as_bytes(), None)
}

/// Create the temporary file through a pinned parent descriptor. A concurrent link
/// swap cannot redirect a write or truncate a file belonging to another binding.
pub fn replace(
    base: &Path,
    path: &Path,
    content: &[u8],
    executable: Option<bool>,
) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing directory"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let dir = directory(base, parent, true)?;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("Missing filename"))?;
        #[allow(clippy::unnecessary_cast)] // mode_t is u16 on Darwin, u32 on Linux.
        let mode = match sys::statat(&dir, name, sys::AtFlags::SYMLINK_NOFOLLOW) {
            Ok(m)
                if sys::FileType::from_raw_mode(m.st_mode) == sys::FileType::RegularFile
                    && m.st_nlink == 1 =>
            {
                (m.st_mode & 0o777) as u32
            }
            Err(rustix::io::Errno::NOENT) => 0o600,
            _ => return Err(io::Error::other("Invalid file destination")),
        };
        let mode = match executable {
            Some(true) => mode | 0o100,
            Some(false) => mode & !0o111,
            None => mode,
        };
        let temp = format!(
            ".kipivo-{}-{}.tmp",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let mut file = File::from(sys::openat(
            &dir,
            temp.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )?);
        let result = (|| -> io::Result<()> {
            file.write_all(content)?;
            file.set_permissions(fs::Permissions::from_mode(mode))?;
            sys::renameat(&dir, temp.as_str(), &dir, name)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = sys::unlinkat(&dir, temp.as_str(), sys::AtFlags::empty());
        }
        result
    }
    #[cfg(not(unix))]
    {
        let _ = (base, executable);
        fs::create_dir_all(parent)?;
        fs::write(path, content)
    }
}

pub fn create_directory(base: &Path, path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        let parent = directory(base, path.parent().unwrap(), false)?;
        sys::mkdirat(parent, path.file_name().unwrap(), Mode::RWXU)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = base;
        fs::create_dir(path)
    }
}

pub fn remove(base: &Path, path: &Path, is_dir: bool) -> io::Result<()> {
    #[cfg(unix)]
    {
        let parent = directory(base, path.parent().unwrap(), false)?;
        let flags = if is_dir {
            sys::AtFlags::REMOVEDIR
        } else {
            sys::AtFlags::empty()
        };
        sys::unlinkat(parent, path.file_name().unwrap(), flags)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = base;
        if is_dir {
            fs::remove_dir(path)
        } else {
            fs::remove_file(path)
        }
    }
}
