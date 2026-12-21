//! Credential storage. The WebView cannot choose a backend, service, account name or file.
#[cfg(all(dev, debug_assertions))]
mod temporary;

use std::{
    fs::{self, File},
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

trait Slot {
    fn read(&mut self) -> Result<Option<String>>;
    fn write(&mut self, value: &str) -> Result<()>;
    fn clear(&mut self) -> Result<()>;
}

#[derive(Default)]
enum Backend {
    #[default]
    Keyring,
    #[cfg(all(dev, debug_assertions))]
    Temporary(temporary::Temporary),
}

struct Write {
    receipt: Option<u32>,
    token: String,
}

#[derive(Default)]
struct Writes {
    next_id: u32,
    pending: Option<Write>,
}

impl Writes {
    // Invalidate before checking storage availability. A late confirmation must
    // never commit a write once its owner cancelled or the next page tried to load.
    fn abandon(&mut self, token: Option<&str>) -> bool {
        let Some(write) = self.pending.as_mut() else {
            return false;
        };
        if token.is_some_and(|token| token != write.token) {
            return false;
        }
        write.receipt = None;
        true
    }
}

struct Storage {
    backend: Backend,
    writes: Writes,
    lock: Option<File>,
}

// All processes using this application identifier share the OS credential store.
// The lock file stays empty. A competing host must not wait on another host's OS prompt.
fn lock_keyring(directory: &Path) -> Result<File> {
    fs::create_dir_all(directory).map_err(|_| AccountError::Storage)?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("keyring.lock"))
        .map_err(|_| AccountError::Storage)?;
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
    pub fn new(identifier: &str, origin: Option<String>, directory: Option<PathBuf>) -> Self {
        #[cfg(all(dev, debug_assertions))]
        let backend = temporary::select(
            identifier,
            origin.as_deref(),
            std::env::var("KIPIVO_DEV_TOKEN_STORE").ok().as_deref(),
        );
        #[cfg(not(all(dev, debug_assertions)))]
        let backend = Backend::Keyring;
        Self::with_backend(identifier, origin, directory, backend)
    }

    fn with_backend(
        identifier: &str,
        origin: Option<String>,
        directory: Option<PathBuf>,
        backend: Backend,
    ) -> Self {
        Self {
            identifier: identifier.into(),
            origin,
            directory,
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
            match backend {
                Backend::Keyring => {
                    // Keep the file locked across a provisional save until confirmation or rollback.
                    let guard = match lock.take() {
                        Some(file) => file,
                        None => lock_keyring(directory.as_deref().ok_or(AccountError::Storage)?)?,
                    };
                    let mut slot = entry(&service, &origin);
                    let slot = slot
                        .as_mut()
                        .map_err(|_| AccountError::Storage)
                        .map(|slot| slot as &mut dyn Slot);
                    let result = action(slot, writes);
                    if writes.pending.is_some() {
                        *lock = Some(guard);
                    }
                    result
                }
                #[cfg(all(dev, debug_assertions))]
                Backend::Temporary(slot) => action(Ok(slot), writes),
            }
        })
        .await
        .map_err(|_| AccountError::Storage)?
    }

    async fn load(&self) -> Result<Option<String>> {
        self.access(|slot, writes| {
            // A new WebView or host may load before the previous page confirmed its save.
            writes.abandon(None);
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
            writes.pending = None;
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
            writes.pending = Some(Write {
                receipt: Some(id),
                token,
            });
            Ok(id)
        })
        .await
    }

    async fn confirm(&self, write_id: u32) -> Result<()> {
        self.access(move |slot, writes| {
            let write = writes
                .pending
                .as_mut()
                .filter(|write| write.receipt == Some(write_id))
                .ok_or(AccountError::Storage)?;
            // A receipt is single-use, including a failed attempt to promote its value.
            write.receipt = None;
            let slot = slot?;
            let saved = slot.read()?;
            if saved.as_deref().and_then(|v| v.strip_prefix(PENDING)) != Some(&write.token) {
                return Err(AccountError::Storage);
            }
            slot.write(&write.token)?;
            writes.pending = None;
            Ok(())
        })
        .await
    }

    async fn delete(&self, token: String) -> Result<bool> {
        validate(&token)?;
        self.access(move |slot, writes| {
            let abandoned = writes.abandon(Some(&token));
            let slot = slot?;
            let matches = slot
                .read()?
                .is_some_and(|value| value.strip_prefix(PENDING).unwrap_or(&value) == token);
            if matches {
                slot.clear()?;
            }
            if abandoned {
                writes.pending = None;
            }
            Ok(matches)
        })
        .await
    }
}

fn validate(token: &str) -> Result<()> {
    if (1..=4096).contains(&token.len())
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
