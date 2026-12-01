use rustix::fs::OFlags;
use serde::Serialize;
use std::{
    borrow::Cow,
    fs::{self, DirBuilder, File, OpenOptions, Permissions},
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{Home, wire::valid_id};

pub const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
pub const LOG_GENERATIONS: usize = 5;
const REDACTED: &str = "[redacted]";

#[derive(Default)]
pub struct Redactor(Vec<String>);

impl Redactor {
    pub fn new(runner_token: String) -> Self {
        Self::default().with_token(runner_token)
    }

    pub fn with_token(mut self, token: String) -> Self {
        if !token.is_empty() {
            self.0.push(token);
        }
        self
    }

    pub fn text<'a>(&self, text: &'a str) -> Cow<'a, str> {
        let lower = text.to_ascii_lowercase();
        if self.0.iter().any(|token| text.contains(token))
            || [
                "kip_",
                "kr_",
                "access_token",
                "user-session",
                "set-auth-token",
                "authorization",
                "runner_token",
                "runner-token",
                "runnertoken",
                "password",
                "api_key",
                "api-key",
                "secret",
                "diff --git",
                "diff --cc",
                "@@",
                "+++ ",
                "--- ",
            ]
            .iter()
            .any(|marker| lower.contains(marker))
            || lower.split_ascii_whitespace().any(|word| {
                matches!(
                    word.trim_matches(|ch: char| !ch.is_ascii_alphabetic()),
                    "bearer" | "basic"
                )
            })
            || text.contains('=')
            || text.chars().any(char::is_control)
            || (text.contains("://") && text.contains('@'))
        {
            return Cow::Borrowed(REDACTED);
        }
        Cow::Borrowed(text)
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum Level {
    Info,
    Warn,
    Error,
}

#[derive(Serialize)]
struct Entry<'a> {
    // UTC, as Unix milliseconds. This is independent of the host time zone.
    timestamp: u128,
    level: Level,
    target: &'static str,
    message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<&'a str>,
}

pub(crate) struct Logger {
    disk: Option<RollingLog>,
    redactor: Redactor,
}

impl Logger {
    pub(crate) fn new(home: &Home) -> Self {
        let disk = RollingLog::open(home.0.join("logs"), MAX_LOG_BYTES, LOG_GENERATIONS).ok();
        let logger = Self {
            disk,
            redactor: Redactor::default(),
        };
        if logger.disk.is_none() {
            logger.emit(
                Level::Warn,
                "daemon",
                "File logging unavailable. Check log directory and file permissions.",
                None,
            );
        }
        logger
    }

    pub(crate) fn set_token(&mut self, token: String) {
        self.redactor = Redactor::new(token);
    }

    pub(crate) fn emit(
        &self,
        level: Level,
        target: &'static str,
        message: &str,
        run_id: Option<&str>,
    ) {
        let mut line = self.entry(level, target, message, run_id);
        line.push(b'\n');
        // Ignore stderr I/O failure when running under a supervisor without a console.
        let _ = io::stderr().lock().write_all(&line);
        if let Some(disk) = &self.disk
            && disk.append(&line).is_err()
        {
            let _ = io::stderr()
                .lock()
                .write_all(b"Could not append to the daemon log.\n");
        }
    }

    fn entry(
        &self,
        level: Level,
        target: &'static str,
        message: &str,
        run_id: Option<&str>,
    ) -> Vec<u8> {
        let message = self.redactor.text(message);
        let run_id = run_id.filter(|id| valid_id(id) && self.redactor.text(id) == *id);
        serde_json::to_vec(&Entry {
            timestamp: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
            level,
            target,
            message: &message,
            run_id,
        })
        .expect("primitive log fields are serializable")
    }
}

// The caller holds daemon.lock while constructing and using this writer.
struct RollingLog {
    directory: PathBuf,
    limit: u64,
    generations: usize,
}

impl RollingLog {
    fn open(directory: PathBuf, limit: u64, generations: usize) -> io::Result<Self> {
        match DirBuilder::new().mode(0o700).create(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let dir = OpenOptions::new()
            .read(true)
            .custom_flags((OFlags::NOFOLLOW | OFlags::DIRECTORY).bits() as i32)
            .open(&directory)?;
        dir.set_permissions(Permissions::from_mode(0o700))?;
        let log = Self {
            directory,
            limit,
            generations,
        };
        log.prepare()?;
        Ok(log)
    }

    fn prepare(&self) -> io::Result<()> {
        for entry in fs::read_dir(&self.directory)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(generation) = name.to_str().and_then(log_generation) else {
                continue;
            };
            if generation > self.generations {
                fs::remove_file(entry.path())?;
                continue;
            }
            let file = open_file(&entry.path(), true, false)?;
            file.set_permissions(Permissions::from_mode(0o600))?;
            if file.metadata()?.len() > self.limit {
                file.set_len(0)?;
            }
        }
        Ok(())
    }

    fn append(&self, line: &[u8]) -> io::Result<()> {
        if line.len() as u64 > self.limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "log entry exceeds file limit",
            ));
        }
        let path = self.directory.join(file_name(0));
        let mut file = open_file(&path, true, true)?;
        file.set_permissions(Permissions::from_mode(0o600))?;
        if file.metadata()?.len() + line.len() as u64 > self.limit {
            drop(file);
            self.rotate()?;
            file = open_file(&path, true, true)?;
            file.set_permissions(Permissions::from_mode(0o600))?;
        }
        file.write_all(line)
    }

    fn rotate(&self) -> io::Result<()> {
        let remove = fs::remove_file(self.directory.join(file_name(self.generations)));
        if let Err(error) = remove
            && error.kind() != io::ErrorKind::NotFound
        {
            return Err(error);
        }
        for generation in (1..=self.generations).rev() {
            let previous = self.directory.join(file_name(generation - 1));
            let rotated = self.directory.join(file_name(generation));
            if let Err(error) = fs::rename(previous, rotated)
                && error.kind() != io::ErrorKind::NotFound
            {
                return Err(error);
            }
        }
        Ok(())
    }
}

fn log_generation(name: &str) -> Option<usize> {
    if name == "daemon.log" {
        return Some(0);
    }
    let generation = name.strip_prefix("daemon.log.")?;
    let parsed = generation.parse::<usize>().ok()?;
    (parsed != 0 && generation == parsed.to_string()).then_some(parsed)
}

fn file_name(generation: usize) -> String {
    if generation == 0 {
        "daemon.log".into()
    } else {
        format!("daemon.log.{generation}")
    }
}

fn open_file(path: &Path, append: bool, create: bool) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(!append)
        .append(append)
        .create(create)
        .mode(0o600)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid daemon log file",
        ));
    }
    Ok(file)
}

/// Opens a private log generation without following symlinks. Zero is the current log.
pub fn open_daemon_log(home: &Home, generation: usize) -> io::Result<File> {
    let directory = home.0.join("logs");
    let meta = directory.symlink_metadata()?;
    if !meta.is_dir() || meta.permissions().mode() & 0o7777 != 0o700 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "invalid daemon log directory",
        ));
    }
    if generation > LOG_GENERATIONS {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid daemon log generation",
        ));
    }
    let file = open_file(&directory.join(file_name(generation)), false, false)?;
    if file.metadata()?.permissions().mode() & 0o7777 != 0o600 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "invalid daemon log permissions",
        ));
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_and_bounds_all_retained_files_and_restricts_permissions() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let directory = temp.path().join("logs");
        fs::create_dir(&directory)?;
        fs::set_permissions(&directory, Permissions::from_mode(0o755))?;
        fs::write(directory.join("daemon.log.8"), "obsolete")?;
        fs::write(directory.join("daemon.log.3"), vec![b'x'; 1000])?;

        let limit = 96;
        let log = RollingLog::open(directory.clone(), limit, LOG_GENERATIONS)?;
        assert!(!directory.join("daemon.log.8").exists());
        assert_eq!(fs::metadata(directory.join("daemon.log.3"))?.len(), 0);
        for number in 0..20 {
            log.append(format!("entry {number:02} {}\n", "x".repeat(60)).as_bytes())?;
        }
        assert_eq!(
            fs::metadata(&directory)?.permissions().mode() & 0o7777,
            0o700
        );
        assert_eq!(fs::read_dir(&directory)?.count(), LOG_GENERATIONS + 1);
        let mut total = 0;
        for generation in 0..=LOG_GENERATIONS {
            let path = directory.join(file_name(generation));
            let metadata = fs::metadata(&path)?;
            assert_eq!(metadata.permissions().mode() & 0o7777, 0o600);
            assert!(metadata.len() <= limit);
            assert!(
                fs::read_to_string(path)?.starts_with(&format!("entry {:02} ", 19 - generation))
            );
            total += metadata.len();
        }
        assert!(total <= limit * (LOG_GENERATIONS as u64 + 1));
        Ok(())
    }

    #[test]
    fn never_persists_credential_or_payload_values() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let home = Home::new(temp.path().join("home"))?;
        let mut logger = Logger::new(&home);
        logger.set_token("fixture-enrollment-opaque".into());
        for (value, sensitive) in [
            ("Runner connected", false),
            ("fixture-enrollment-opaque", true),
            ("Bearer fixture-bearer", true),
            ("authorization: Basic fixture-basic", true),
            ("contains kip_fixture", true),
            (r#"{"runner_token":"fixture-json"}"#, true),
            ("DYNAMIC_ENV=fixture-env", true),
            ("diff --git a/fixture-file b/fixture-file", true),
        ] {
            logger.emit(Level::Info, "daemon", value, None);
            let data = fs::read_to_string(home.0.join("logs/daemon.log"))?;
            let entry: serde_json::Value = serde_json::from_str(data.lines().last().unwrap())?;
            assert!(entry["timestamp"].is_number());
            assert_eq!(entry["level"], "INFO");
            assert_eq!(entry["target"], "daemon");
            assert_eq!(entry["message"], if sensitive { REDACTED } else { value });
            if sensitive {
                assert!(!data.contains(value));
            }
        }
        Ok(())
    }

    #[test]
    fn refuses_to_follow_log_symlinks() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let home = Home::new(temp.path().join("home"))?;
        let outside = temp.path().join("outside");
        fs::write(&outside, "outside")?;
        let logs = home.0.join("logs");
        DirBuilder::new().mode(0o700).create(&logs)?;
        std::os::unix::fs::symlink(&outside, logs.join("daemon.log"))?;
        assert!(open_daemon_log(&home, 0).is_err());
        assert!(RollingLog::open(logs, MAX_LOG_BYTES, LOG_GENERATIONS).is_err());
        assert_eq!(fs::read_to_string(outside)?, "outside");
        Ok(())
    }
}
