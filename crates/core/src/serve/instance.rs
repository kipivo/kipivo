//! Single-instance lock (`serve.lock`) and discovery manifest (`serve.json`)
//! for `kipivo-core serve`.
//!
//! Ensures at most one `kipivo-core serve` daemon runs per `data_dir` so
//! desktop and CLI never run competing schedulers against the same SQLite DB.

use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::PROTOCOL_VERSION;

pub(crate) const LOCK_FILE: &str = "serve.lock";
pub(crate) const MANIFEST_FILE: &str = "serve.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceInfo {
    pub pid: u32,
    pub port: u16,
    pub version: String,
    pub protocol: u32,
    pub started_at: u64,
}

pub(crate) struct InstanceGuard {
    _lock: File,
    manifest_path: PathBuf,
    info: InstanceInfo,
}

impl InstanceGuard {
    /// Acquires an exclusive non-blocking OS lock on `data_dir/serve.lock` and
    /// writes `data_dir/serve.json` atomically.
    pub(crate) fn acquire(data_dir: &Path, port: u16) -> Result<Self, String> {
        crate::storage::ensure_private_dir(data_dir)?;
        let lock_path = data_dir.join(LOCK_FILE);
        let lock_file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| format!("cannot open {LOCK_FILE}: {e}"))?;
        crate::storage::ensure_private_file_mode(&lock_path)?;
        lock_file.try_lock().map_err(|err| match err {
            fs::TryLockError::WouldBlock => {
                "another kipivo-core serve instance is already running for this data directory"
                    .to_string()
            }
            fs::TryLockError::Error(io_err) => format!("cannot lock {LOCK_FILE}: {io_err}"),
        })?;

        let started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let info = InstanceInfo {
            pid: std::process::id(),
            port,
            version: env!("CARGO_PKG_VERSION").to_string(),
            protocol: PROTOCOL_VERSION,
            started_at,
        };
        let manifest_path = data_dir.join(MANIFEST_FILE);
        let payload = serde_json::to_vec_pretty(&info)
            .map_err(|e| format!("cannot encode {MANIFEST_FILE}: {e}"))?;
        write_private_manifest(&manifest_path, &payload)?;

        Ok(Self {
            _lock: lock_file,
            manifest_path,
            info,
        })
    }
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        if let Ok(raw) = fs::read(&self.manifest_path)
            && let Ok(current) = serde_json::from_slice::<InstanceInfo>(&raw)
            && current.pid == self.info.pid
            && current.port == self.info.port
        {
            let _ = fs::remove_file(&self.manifest_path);
        }
        let _ = self._lock.unlock();
    }
}

fn write_private_manifest(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("missing manifest directory")?;
    let tmp = parent.join(format!(".{MANIFEST_FILE}.{}.tmp", std::process::id()));
    let write_res = (|| -> Result<(), String> {
        let mut f = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|e| format!("cannot create manifest temp file: {e}"))?;
        crate::storage::ensure_private_file_mode(&tmp)?;
        use std::io::Write as _;
        f.write_all(bytes)
            .map_err(|e| format!("cannot write manifest: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("cannot sync manifest: {e}"))?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("cannot replace {MANIFEST_FILE}: {e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_instance_lock_prevents_duplicate_servers_and_cleans_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let guard = InstanceGuard::acquire(dir.path(), 4864).unwrap();
        let raw = fs::read(dir.path().join(MANIFEST_FILE)).unwrap();
        let info: InstanceInfo = serde_json::from_slice(&raw).unwrap();
        assert_eq!(info.port, 4864);
        assert_eq!(info.protocol, PROTOCOL_VERSION);

        let err = InstanceGuard::acquire(dir.path(), 4865)
            .err()
            .expect("second instance should fail lock");
        assert!(err.contains("already running"));

        drop(guard);
        assert!(!dir.path().join(MANIFEST_FILE).exists());
        let second = InstanceGuard::acquire(dir.path(), 4865).unwrap();
        drop(second);
    }
}
