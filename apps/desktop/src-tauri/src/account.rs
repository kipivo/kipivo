//! Credential storage. The WebView cannot choose a backend, service, account name or file.
mod file;
#[cfg(all(dev, debug_assertions))]
mod temporary;

use std::{
    fs::{File, TryLockError},
    path::{Path, PathBuf},
    sync::Arc,
};

#[cfg(target_os = "macos")]
use apple_native_keyring_store::keychain::Store;
use keyring_core::{Entry, Error, api::CredentialStoreApi};
use serde::Serialize;
use tauri::State;
use tokio::sync::Mutex;
#[cfg(windows)]
use windows_native_keyring_store::Store;
#[cfg(all(unix, not(target_os = "macos")))]
use zbus_secret_service_keyring_store::Store;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
pub enum AccountError {
    #[serde(rename = "ACCOUNT_CONFIG")]
    Config,
    #[serde(rename = "ACCOUNT_STORAGE")]
    Storage,
}

type Result<T> = std::result::Result<T, AccountError>;

// ':' cannot occur in a bearer token. Keep the provisional state in the same
// credential as the secret so a lost process (and its lock) cannot commit it.
const PENDING: &str = "pending:";
const MAX_TOKEN_LEN: usize = 4096;

trait Slot {
    fn read(&mut self) -> Result<Option<String>>;
    fn write(&mut self, value: &str) -> Result<()>;
    fn clear(&mut self) -> Result<()>;
}

enum Backend {
    File,
    Keyring,
    #[cfg(all(dev, debug_assertions))]
    Temporary(temporary::Temporary),
}

impl Backend {
    fn select(identifier: &str, origin: Option<&str>, mode: Option<&str>) -> Self {
        // Only a local debugging session can opt out of the environment's file store.
        if cfg!(all(dev, debug_assertions))
            && identifier.ends_with(".dev")
            && mode.is_some()
            && origin
                .and_then(|site| tauri::Url::parse(site).ok())
                .is_some_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
                })
        {
            return match mode {
                Some("file") => Self::File,
                #[cfg(all(dev, debug_assertions))]
                Some("temporary") => Self::Temporary(temporary::Temporary::default()),
                _ => Self::Keyring,
            };
        }
        Self::File
    }
}

struct Write {
    receipt: u32,
    token: String,
}

#[derive(Default)]
struct Writes {
    next_id: u32,
    pending: Option<Write>,
}

struct Storage {
    backend: Backend,
    writes: Writes,
    lock: Option<File>,
}

// All processes using this application identifier share the persistent store.
// The lock file stays empty. A competing host must not wait on another host's OS prompt.
fn lock_store(directory: &Path) -> Result<File> {
    let file = file::open_lock(directory)?;
    // Allow short overlapping reads, but never wait indefinitely on another OS prompt.
    for delay in [5, 10, 20, 40] {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) => {
                std::thread::sleep(std::time::Duration::from_millis(delay))
            }
            Err(TryLockError::Error(_)) => return Err(AccountError::Storage),
        }
    }
    file.try_lock().map_err(|_| AccountError::Storage)?;
    Ok(file)
}

pub struct Credentials {
    identifier: String,
    origin: Option<String>,
    directory: Option<PathBuf>,
    entry: fn(&str, &str) -> keyring_core::Result<Entry>,
    gate: Arc<Mutex<Storage>>,
}

impl Credentials {
    pub fn new(identifier: &str, origin: Option<String>, home: Option<PathBuf>) -> Self {
        #[cfg(all(dev, debug_assertions))]
        let mode = std::env::var("KIPIVO_DEV_TOKEN_STORE").ok();
        #[cfg(not(all(dev, debug_assertions)))]
        let mode: Option<String> = None;
        let backend = Backend::select(identifier, origin.as_deref(), mode.as_deref());
        Self::with_backend(identifier, origin, home, backend)
    }

    fn with_backend(
        identifier: &str,
        origin: Option<String>,
        home: Option<PathBuf>,
        backend: Backend,
    ) -> Self {
        Self {
            identifier: identifier.into(),
            origin,
            directory: crate::profile_directory(identifier, home),
            // Secret Service may start after the desktop app. Reconnect on each attempt.
            entry: |service, origin| Store::new()?.build(service, origin, None),
            gate: Arc::new(Mutex::new(Storage {
                backend,
                writes: Writes::default(),
                lock: None,
            })),
        }
    }

    async fn access<T: Send + 'static>(
        &self,
        action: impl FnOnce(Result<&mut dyn Slot>, &mut Writes) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let service = self.identifier.clone();
        let origin = self.origin.clone().ok_or(AccountError::Config)?;
        let directory = self.directory.clone();
        let entry = self.entry;
        // Keep the permit in the worker even if the WebView closes during an OS prompt.
        let mut storage = self.gate.clone().lock_owned().await;
        tauri::async_runtime::spawn_blocking(move || {
            let Storage {
                backend,
                writes,
                lock,
            } = &mut *storage;
            // Pass open failures to the operation too. A failed confirmation or
            // cancellation must still consume its receipt and release the lock.
            fn slot(value: &mut Result<impl Slot>) -> Result<&mut dyn Slot> {
                match value {
                    Ok(value) => Ok(value),
                    Err(error) => Err(*error),
                }
            }
            let mut acquire = || {
                let sessions = file::sessions(directory.as_deref().ok_or(AccountError::Storage)?)?;
                if lock.is_none() {
                    *lock = Some(lock_store(&sessions)?);
                }
                Ok(sessions)
            };
            let result = match backend {
                Backend::Keyring => {
                    let mut value = acquire()
                        .and_then(|_| entry(&service, &origin).map_err(|_| AccountError::Storage));
                    action(slot(&mut value), writes)
                }
                Backend::File => {
                    let mut value =
                        acquire().and_then(|directory| file::SessionFile::new(directory, &origin));
                    action(slot(&mut value), writes)
                }
                #[cfg(all(dev, debug_assertions))]
                Backend::Temporary(value) => action(Ok(value), writes),
            };
            if writes.pending.is_none() {
                *lock = None;
            }
            result
        })
        .await
        .map_err(|_| AccountError::Storage)?
    }

    async fn load(&self) -> Result<Option<String>> {
        self.access(|slot, writes| {
            // A new WebView or host may load before the previous page confirmed its save.
            // Drop the receipt even on failure. The durable marker protects an
            // abandoned value while another host retries its removal.
            writes.pending = None;
            let slot = slot?;
            let saved = match slot.read()? {
                Some(value) if value.starts_with(PENDING) => {
                    slot.clear()?;
                    None
                }
                Some(token) => {
                    validate(&token)?;
                    Some(token)
                }
                None => None,
            };
            Ok(saved)
        })
        .await
    }

    async fn save(&self, token: String) -> Result<u32> {
        validate(&token)?;
        self.access(move |slot, writes| {
            let slot = slot?;
            if writes.pending.is_some() || slot.read()?.is_some() {
                return Err(AccountError::Storage);
            }
            let id = writes.next_id.checked_add(1).ok_or(AccountError::Storage)?;
            slot.write(&format!("{PENDING}{token}"))?;
            writes.next_id = id;
            writes.pending = Some(Write { receipt: id, token });
            Ok(id)
        })
        .await
    }

    async fn confirm(&self, write_id: u32) -> Result<()> {
        self.access(move |slot, writes| {
            // Consume a matching receipt before any fallible storage operation.
            let write = writes
                .pending
                .take_if(|write| write.receipt == write_id)
                .ok_or(AccountError::Storage)?;
            let slot = slot?;
            let saved = slot.read()?;
            if saved.as_deref().and_then(|v| v.strip_prefix(PENDING)) != Some(&write.token) {
                return Err(AccountError::Storage);
            }
            slot.write(&write.token)?;
            Ok(())
        })
        .await
    }

    async fn delete(&self, token: String) -> Result<bool> {
        validate(&token)?;
        self.access(move |slot, writes| {
            writes.pending.take_if(|write| write.token == token);
            let slot = slot?;
            let matches = slot
                .read()?
                .is_some_and(|value| value.strip_prefix(PENDING).unwrap_or(&value) == token);
            if matches {
                slot.clear()?;
            }
            Ok(matches)
        })
        .await
    }
}

fn validate(token: &str) -> Result<()> {
    if (1..=MAX_TOKEN_LEN).contains(&token.len())
        && token
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~+/=".contains(&byte))
    {
        Ok(())
    } else {
        Err(AccountError::Storage)
    }
}

impl Slot for Entry {
    fn read(&mut self) -> Result<Option<String>> {
        match self.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(AccountError::Storage),
        }
    }

    fn write(&mut self, value: &str) -> Result<()> {
        self.set_password(value).map_err(|_| AccountError::Storage)
    }

    fn clear(&mut self) -> Result<()> {
        match self.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(AccountError::Storage),
        }
    }
}

#[tauri::command]
pub async fn load_token(credentials: State<'_, Credentials>) -> Result<Option<String>> {
    credentials.load().await
}

#[tauri::command]
pub async fn save_token(credentials: State<'_, Credentials>, token: String) -> Result<u32> {
    credentials.save(token).await
}

#[tauri::command]
pub async fn confirm_token_save(credentials: State<'_, Credentials>, write_id: u32) -> Result<()> {
    credentials.confirm(write_id).await
}

#[tauri::command]
pub async fn delete_token(credentials: State<'_, Credentials>, token: String) -> Result<bool> {
    credentials.delete(token).await
}

#[cfg(test)]
mod tests;
