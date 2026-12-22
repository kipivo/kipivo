//! Opt-in local history. Each owner has a private directory with a manifest and
//! content-addressed thread shards so a save only rewrites conversations that changed.
use super::ChatError;
use crate::private_fs::{
    PRIVATE_MODE_MASK, PROFILE_MODE_MASK, check_dir, ensure_dir, lock_file, open_private_file,
    write_atomic,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

const MAX_MANIFEST_BYTES: u64 = 4 * 1024 * 1024;
const MAX_THREAD_BYTES: u64 = 8 * 1024 * 1024;
const MAX_THREADS: usize = 4096;
const MAX_ID_CHARS: usize = 256;
const MANIFEST_VERSION: u32 = 1;

#[derive(Clone)]
pub struct Library(pub Option<PathBuf>);

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
pub struct Stored {
    pub revision: String,
    pub content: Option<String>,
    pub skipped: u32,
}

#[derive(serde::Serialize, serde::Deserialize, specta::Type, Debug)]
pub struct LibraryChange {
    pub threads: Vec<ThreadChange>,
    pub projects: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, specta::Type, Debug)]
pub struct ThreadChange {
    pub id: String,
    pub content: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
struct Manifest {
    version: u32,
    projects: Vec<Value>,
    threads: Vec<ThreadRef>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
struct ThreadRef {
    id: String,
    digest: String,
}

fn digest(bytes: &[u8]) -> String {
    crate::chat::session::hex(Sha256::digest(bytes))
}

fn thread_key(id: &str) -> String {
    digest(id.as_bytes())
}

fn shard_name(id: &str, digest: &str) -> String {
    format!("{}-{digest}.json", thread_key(id))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.chars().count() <= MAX_ID_CHARS && !id.contains('\0')
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn read_private(path: &Path, max: u64) -> io::Result<Option<Vec<u8>>> {
    let Some(file) = open_private_file(path, false, Some(max))? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Some(bytes))
}

fn remove_if_exists(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn lock_owner(lock_path: &Path) -> Result<fs::File, ChatError> {
    lock_file(lock_path).map_err(|error| {
        if error.kind() == io::ErrorKind::WouldBlock {
            ChatError::ChatBusy
        } else {
            ChatError::ChatUnavailable
        }
    })
}

fn validate_manifest(manifest: &Manifest) -> Result<(), ChatError> {
    if manifest.version != MANIFEST_VERSION || manifest.threads.len() > MAX_THREADS {
        return Err(ChatError::ChatUnavailable);
    }
    let mut ids = BTreeSet::new();
    for thread in &manifest.threads {
        if !valid_id(&thread.id) || !valid_digest(&thread.digest) || !ids.insert(&thread.id) {
            return Err(ChatError::ChatUnavailable);
        }
    }
    Ok(())
}

fn read_manifest(dir: &Path) -> Result<Option<(Manifest, String, Vec<u8>)>, ChatError> {
    let path = dir.join("manifest.json");
    let Some(bytes) =
        read_private(&path, MAX_MANIFEST_BYTES).map_err(|_| ChatError::ChatUnavailable)?
    else {
        return Ok(None);
    };
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|_| ChatError::ChatUnavailable)?;
    validate_manifest(&manifest)?;
    let revision = digest(&bytes);
    Ok(Some((manifest, revision, bytes)))
}

fn read_shard(threads: &Path, reference: &ThreadRef) -> Option<Value> {
    let path = threads.join(shard_name(&reference.id, &reference.digest));
    let bytes = read_private(&path, MAX_THREAD_BYTES).ok()??;
    if digest(&bytes) != reference.digest {
        return None;
    }
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    if value.get("id")?.as_str()? != reference.id {
        return None;
    }
    Some(value)
}

// Skipped shard references stay untouched in manifest.json so a temporarily unreadable
// shard is not silently wiped on the next save; clearing history removes them cleanly.
fn load_manifest(dir: &Path, manifest: Manifest, revision: String) -> Result<Stored, ChatError> {
    let threads = dir.join("threads");
    let mut values = Vec::with_capacity(manifest.threads.len());
    let mut skipped = 0u32;
    if !manifest.threads.is_empty() {
        check_dir(&threads, PRIVATE_MODE_MASK).map_err(|_| ChatError::ChatUnavailable)?;
    }
    for reference in &manifest.threads {
        match read_shard(&threads, reference) {
            Some(value) => values.push(value),
            None => skipped = skipped.saturating_add(1),
        }
    }
    if !manifest.threads.is_empty() && values.is_empty() {
        return Err(ChatError::ChatUnavailable);
    }
    let content = serde_json::json!({
        "version": 1,
        "threads": values,
        "projects": manifest.projects,
    });
    Ok(Stored {
        revision,
        content: Some(serde_json::to_string(&content).map_err(|_| ChatError::ChatUnavailable)?),
        skipped,
    })
}

fn prune(threads: &Path, manifest: &Manifest) {
    if check_dir(threads, PRIVATE_MODE_MASK).is_err() {
        return;
    }
    let keep: BTreeSet<String> = manifest
        .threads
        .iter()
        .map(|thread| shard_name(&thread.id, &thread.digest))
        .collect();
    let Ok(entries) = fs::read_dir(threads) else {
        return;
    };
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if keep.contains(&name) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_file() || kind.is_symlink() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn remove_owner_dir(dir: &Path) {
    let threads = dir.join("threads");
    if check_dir(&threads, PRIVATE_MODE_MASK).is_ok() {
        if let Ok(entries) = fs::read_dir(&threads) {
            for entry in entries.flatten() {
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                if kind.is_file() || kind.is_symlink() {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        let _ = fs::remove_dir(&threads);
    }
    let _ = fs::remove_dir(dir);
}

// Only a fixed guest slot or a SHA-256 digest can appear in an owner directory name.
pub(super) fn check_owner(owner: &str) -> Result<(), ChatError> {
    if owner == "guest"
        || (owner.len() == 64
            && owner
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))
    {
        Ok(())
    } else {
        Err(ChatError::ChatUnavailable)
    }
}

impl Library {
    fn location(&self) -> Result<PathBuf, ChatError> {
        self.0
            .as_ref()
            .map(|root| root.join("history-v1"))
            .ok_or(ChatError::ChatUnavailable)
    }

    pub fn load(&self, owner: &str) -> Result<Stored, ChatError> {
        check_owner(owner)?;
        let root = self.location()?;
        match check_dir(&root, PROFILE_MODE_MASK) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(Stored {
                    revision: String::new(),
                    content: None,
                    skipped: 0,
                });
            }
            Err(_) => return Err(ChatError::ChatUnavailable),
        }
        let dir = root.join(owner);
        let lock_path = root.join(format!(".{owner}.lock"));
        let _lock = if dir.symlink_metadata().is_ok() || lock_path.symlink_metadata().is_ok() {
            Some(lock_owner(&lock_path)?)
        } else {
            None
        };
        match check_dir(&dir, PRIVATE_MODE_MASK) {
            Ok(()) => {
                if let Some((manifest, revision, _)) = read_manifest(&dir)? {
                    return load_manifest(&dir, manifest, revision);
                }
                Ok(Stored {
                    revision: String::new(),
                    content: None,
                    skipped: 0,
                })
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Stored {
                revision: String::new(),
                content: None,
                skipped: 0,
            }),
            Err(_) => Err(ChatError::ChatUnavailable),
        }
    }

    pub fn save(
        &self,
        owner: &str,
        expected: &str,
        change: Option<&LibraryChange>,
    ) -> Result<String, ChatError> {
        check_owner(owner)?;
        let root = self.location()?;
        let unavailable = |_: io::Error| ChatError::ChatUnavailable;
        ensure_dir(&root, PROFILE_MODE_MASK, true).map_err(unavailable)?;
        // tempfile passes paths directly to MoveFileExW. Use an extended-length
        // path before appending the owner and shard hashes, which can exceed MAX_PATH.
        #[cfg(windows)]
        let root = root.canonicalize().map_err(unavailable)?;
        let lock_path = root.join(format!(".{owner}.lock"));
        let _lock = lock_owner(&lock_path)?;
        let dir = root.join(owner);
        let existing = match check_dir(&dir, PRIVATE_MODE_MASK) {
            Ok(()) => read_manifest(&dir)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(_) => return Err(ChatError::ChatUnavailable),
        };
        let (revision, mut projects, mut refs, existing_manifest) = match existing {
            Some((manifest, revision, bytes)) => (
                revision,
                manifest.projects,
                manifest
                    .threads
                    .into_iter()
                    .map(|thread| (thread.id.clone(), thread))
                    .collect::<BTreeMap<_, _>>(),
                Some(bytes),
            ),
            None => (String::new(), Vec::new(), BTreeMap::new(), None),
        };
        if revision != expected {
            return Err(ChatError::ChatBusy);
        }
        let Some(change) = change else {
            remove_if_exists(&dir.join("manifest.json")).map_err(unavailable)?;
            remove_owner_dir(&dir);
            return Ok(String::new());
        };
        if let Some(raw) = &change.projects {
            if raw.len() as u64 > MAX_MANIFEST_BYTES {
                return Err(ChatError::ChatUnavailable);
            }
            let value: Value = serde_json::from_str(raw).map_err(|_| ChatError::ChatUnavailable)?;
            projects = value
                .as_array()
                .cloned()
                .ok_or(ChatError::ChatUnavailable)?;
        }
        if change.threads.len() > MAX_THREADS * 2 {
            return Err(ChatError::ChatUnavailable);
        }
        let threads = dir.join("threads");
        let mut writes = BTreeMap::new();
        let mut seen = BTreeSet::new();
        for item in &change.threads {
            if !valid_id(&item.id) || !seen.insert(&item.id) {
                return Err(ChatError::ChatUnavailable);
            }
            match &item.content {
                None => {
                    refs.remove(&item.id);
                    writes.remove(&item.id);
                }
                Some(content) => {
                    if content.is_empty() || content.len() as u64 > MAX_THREAD_BYTES {
                        return Err(ChatError::ChatUnavailable);
                    }
                    let value: Value =
                        serde_json::from_str(content).map_err(|_| ChatError::ChatUnavailable)?;
                    if value.get("id").and_then(Value::as_str) != Some(item.id.as_str()) {
                        return Err(ChatError::ChatUnavailable);
                    }
                    let bytes =
                        serde_json::to_vec(&value).map_err(|_| ChatError::ChatUnavailable)?;
                    if bytes.len() as u64 > MAX_THREAD_BYTES {
                        return Err(ChatError::ChatUnavailable);
                    }
                    let digest = digest(&bytes);
                    let unchanged = refs
                        .get(&item.id)
                        .is_some_and(|thread| thread.digest == digest)
                        && threads
                            .join(shard_name(&item.id, &digest))
                            .symlink_metadata()
                            .is_ok();
                    refs.insert(
                        item.id.clone(),
                        ThreadRef {
                            id: item.id.clone(),
                            digest: digest.clone(),
                        },
                    );
                    if !unchanged {
                        writes.insert(item.id.clone(), (digest, bytes));
                    }
                }
            }
        }
        if refs.len() > MAX_THREADS {
            return Err(ChatError::ChatUnavailable);
        }
        let manifest = Manifest {
            version: MANIFEST_VERSION,
            projects,
            threads: refs.values().cloned().collect(),
        };
        validate_manifest(&manifest)?;
        let bytes = serde_json::to_vec(&manifest).map_err(|_| ChatError::ChatUnavailable)?;
        if bytes.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(ChatError::ChatUnavailable);
        }
        let next_revision = digest(&bytes);
        if writes.is_empty() && existing_manifest.as_deref() == Some(bytes.as_slice()) {
            return Ok(next_revision);
        }
        ensure_dir(&dir, PRIVATE_MODE_MASK, false).map_err(unavailable)?;
        if !refs.is_empty() || !writes.is_empty() {
            ensure_dir(&threads, PRIVATE_MODE_MASK, false).map_err(unavailable)?;
            for (id, (digest, content)) in &writes {
                let target = threads.join(shard_name(id, digest));
                write_atomic(&threads, &target, content).map_err(unavailable)?;
            }
        }
        write_atomic(&dir, &dir.join("manifest.json"), &bytes).map_err(unavailable)?;
        prune(&threads, &manifest);
        Ok(next_revision)
    }
}

#[cfg(test)]
mod tests;
