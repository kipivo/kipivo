#![forbid(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

/// Protected local secret store backed by a 0600-permission JSON vault under `~/.kipivo/secrets.vault.json`.
/// Never logs or prints secret values; keys are strictly validated to avoid traversal or control characters.
pub struct LocalSecretStore {
    vault_path: PathBuf,
}

impl LocalSecretStore {
    pub fn default_path() -> Result<PathBuf, String> {
        if let Ok(explicit) = std::env::var("KIPIVO_SECRETS_VAULT_PATH")
            && !explicit.trim().is_empty()
        {
            return Ok(PathBuf::from(explicit));
        }
        if let Some(dir) = crate::uds_bridge::configured_state_dir()? {
            return Ok(PathBuf::from(dir).join("secrets.vault.json"));
        }
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_else(|_| ".".to_string());
        Ok(PathBuf::from(home)
            .join(".kipivo")
            .join("secrets.vault.json"))
    }

    pub fn open_default() -> Result<Self, String> {
        Ok(Self {
            vault_path: Self::default_path()?,
        })
    }

    #[cfg(test)]
    pub fn at_path(path: impl Into<PathBuf>) -> Self {
        Self {
            vault_path: path.into(),
        }
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        validate_secret_key(key)?;
        let mut map = self.load_map()?;
        map.insert(key.to_string(), value.to_string());
        self.save_map(&map)
    }

    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        validate_secret_key(key)?;
        let map = self.load_map()?;
        Ok(map.get(key).cloned())
    }

    pub fn delete(&self, key: &str) -> Result<bool, String> {
        validate_secret_key(key)?;
        let mut map = self.load_map()?;
        let removed = map.remove(key).is_some();
        if removed {
            self.save_map(&map)?;
        }
        Ok(removed)
    }

    pub fn list_keys(&self) -> Result<Vec<String>, String> {
        let map = self.load_map()?;
        Ok(map.keys().cloned().collect())
    }

    fn load_map(&self) -> Result<BTreeMap<String, String>, String> {
        if !self.vault_path.exists() {
            return Ok(BTreeMap::new());
        }
        let raw = fs::read_to_string(&self.vault_path)
            .map_err(|err| format!("failed to read secret vault: {err}"))?;
        if raw.trim().is_empty() {
            return Ok(BTreeMap::new());
        }
        serde_json::from_str::<BTreeMap<String, String>>(&raw)
            .map_err(|err| format!("corrupt secret vault format: {err}"))
    }

    fn save_map(&self, map: &BTreeMap<String, String>) -> Result<(), String> {
        if let Some(parent) = self.vault_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("failed to create vault directory: {err}"))?;
            set_dir_permissions_0700(parent)?;
        }

        let payload = serde_json::to_string_pretty(map)
            .map_err(|err| format!("failed to serialize secret vault: {err}"))?;
        let tmp_path = self.vault_path.with_extension("json.tmp");
        fs::write(&tmp_path, payload.as_bytes())
            .map_err(|err| format!("failed to write temporary vault file: {err}"))?;
        set_file_permissions_0600(&tmp_path)?;
        fs::rename(&tmp_path, &self.vault_path)
            .map_err(|err| format!("failed to persist secret vault: {err}"))?;
        set_file_permissions_0600(&self.vault_path)?;
        Ok(())
    }
}

fn validate_secret_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 128 {
        return Err("secret key must be 1..=128 characters".to_string());
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/'))
    {
        return Err("secret key contains unsupported characters".to_string());
    }
    Ok(())
}

#[cfg(unix)]
fn set_dir_permissions_0700(path: &Path) -> Result<(), String> {
    let perms = fs::Permissions::from_mode(0o700);
    fs::set_permissions(path, perms)
        .map_err(|err| format!("failed to set 0700 directory permissions: {err}"))
}

#[cfg(not(unix))]
fn set_dir_permissions_0700(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
fn set_file_permissions_0600(path: &Path) -> Result<(), String> {
    let perms = fs::Permissions::from_mode(0o600);
    fs::set_permissions(path, perms)
        .map_err(|err| format!("failed to set 0600 file permissions: {err}"))
}

#[cfg(not(unix))]
fn set_file_permissions_0600(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_store_roundtrip_and_0600_permissions() {
        let dir = std::env::temp_dir().join(format!("kipivo-secret-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let vault_path = dir.join("secrets.vault.json");
        let store = LocalSecretStore::at_path(&vault_path);

        assert_eq!(store.list_keys().expect("list"), Vec::<String>::new());
        store
            .set("cloud.access_token", "tok_secret_value_123")
            .expect("set token");
        store
            .set("provider.openai.api_key", "sk-test-456")
            .expect("set key");

        assert_eq!(
            store.get("cloud.access_token").expect("get"),
            Some("tok_secret_value_123".to_string())
        );
        assert_eq!(
            store.list_keys().expect("list"),
            vec![
                "cloud.access_token".to_string(),
                "provider.openai.api_key".to_string()
            ]
        );

        #[cfg(unix)]
        {
            let mode = fs::metadata(&vault_path)
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        assert!(store.delete("cloud.access_token").expect("delete"));
        assert_eq!(
            store.get("cloud.access_token").expect("get after del"),
            None
        );

        assert!(store.set("../bad key", "x").is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
