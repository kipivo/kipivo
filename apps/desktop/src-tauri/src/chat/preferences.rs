//! Native desktop preference storage under the host-selected profile directory.
//! Keeps device appearance/favorites and per-workspace model selections in a private
//! atomic JSON file without spawning Node.js on startup or settings changes.
use super::{ChatError, library};
use crate::{
    locale::DialogLocale,
    private_fs::{
        PROFILE_MODE_MASK, check_dir, ensure_dir, lock_file, open_private_file, write_atomic,
    },
};
use std::{
    collections::{BTreeMap, HashSet},
    io::{self, Read},
    path::Path,
};

const FILE_NAME: &str = "preferences.json";
const LOCK_NAME: &str = ".preferences.lock";
const MAX_BYTES: u64 = 512 * 1024;
const MAX_FAVORITES: usize = 256;

#[derive(
    Clone, Default, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize, specta::Type,
)]
#[serde(deny_unknown_fields)]
pub struct DevicePreferences {
    pub locale: Option<DialogLocale>,
    pub theme: Option<String>,
    pub favorites: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct ModelPreference {
    pub model: String,
    pub effort: Option<String>,
    pub fast: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct SavedModel {
    pub selection: Option<ModelPreference>,
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    #[serde(default)]
    device: DevicePreferences,
    #[serde(default)]
    models: BTreeMap<String, ModelPreference>,
}

fn canonical_model_key(value: &str) -> Result<String, ChatError> {
    if value.len() > 1024 {
        return Err(ChatError::ChatUnavailable);
    }
    let parts: Vec<String> = serde_json::from_str(value).map_err(|_| ChatError::ChatUnavailable)?;
    if parts.len() != 3
        || !matches!(parts[0].as_str(), "codex" | "pi" | "kipivo" | "acp")
        || parts.iter().any(|part| part.chars().any(char::is_control))
    {
        return Err(ChatError::ChatUnavailable);
    }
    serde_json::to_string(&parts).map_err(|_| ChatError::ChatUnavailable)
}

fn validate_theme(theme: &str) -> Result<(), ChatError> {
    if matches!(theme, "light" | "dark" | "system") {
        Ok(())
    } else {
        Err(ChatError::ChatUnavailable)
    }
}

fn validate_effort(effort: &str) -> Result<(), ChatError> {
    if kipivo_agent::ReasoningEffort::is_valid_name(effort) {
        Ok(())
    } else {
        Err(ChatError::ChatUnavailable)
    }
}

fn validate_device(values: DevicePreferences) -> Result<DevicePreferences, ChatError> {
    if let Some(theme) = &values.theme {
        validate_theme(theme)?;
    }
    let favorites = match values.favorites {
        None => None,
        Some(items) => {
            if items.len() > MAX_FAVORITES {
                return Err(ChatError::ChatUnavailable);
            }
            let mut seen = HashSet::with_capacity(items.len());
            let mut unique = Vec::with_capacity(items.len());
            for item in items {
                let key = canonical_model_key(&item)?;
                if seen.insert(key.clone()) {
                    unique.push(key);
                }
            }
            Some(unique)
        }
    };
    Ok(DevicePreferences {
        locale: values.locale,
        theme: values.theme,
        favorites,
    })
}

fn validate_selection(selection: ModelPreference) -> Result<ModelPreference, ChatError> {
    if let Some(effort) = &selection.effort {
        validate_effort(effort)?;
    }
    Ok(ModelPreference {
        model: canonical_model_key(&selection.model)?,
        effort: selection.effort,
        fast: selection.fast,
    })
}

fn read_stored(profile: &Path) -> Result<(Stored, bool), ChatError> {
    let path = profile.join(FILE_NAME);
    let Some(file) =
        open_private_file(&path, false, Some(MAX_BYTES)).map_err(|_| ChatError::ChatUnavailable)?
    else {
        return Ok((Stored::default(), false));
    };
    let mut raw = String::new();
    file.take(MAX_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|_| ChatError::ChatUnavailable)?;
    if raw.len() as u64 > MAX_BYTES {
        return Err(ChatError::ChatUnavailable);
    }
    let stored: Stored = serde_json::from_str(&raw).map_err(|_| ChatError::ChatUnavailable)?;
    let device = validate_device(stored.device)?;
    let mut models = BTreeMap::new();
    for (owner, selection) in stored.models {
        library::check_owner(&owner)?;
        models.insert(owner, validate_selection(selection)?);
    }
    Ok((Stored { device, models }, true))
}

fn save_stored(profile: &Path, stored: &Stored) -> Result<(), ChatError> {
    let bytes = serde_json::to_vec(stored).map_err(|_| ChatError::ChatUnavailable)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(ChatError::ChatUnavailable);
    }
    write_atomic(profile, &profile.join(FILE_NAME), &bytes).map_err(|_| ChatError::ChatUnavailable)
}

fn acquire(profile: &Path) -> Result<std::fs::File, ChatError> {
    if !profile.is_absolute() {
        return Err(ChatError::ChatUnavailable);
    }
    ensure_dir(profile, PROFILE_MODE_MASK, false).map_err(|_| ChatError::ChatUnavailable)?;
    lock_file(&profile.join(LOCK_NAME)).map_err(|error| {
        if error.kind() == io::ErrorKind::WouldBlock {
            ChatError::ChatBusy
        } else {
            ChatError::ChatUnavailable
        }
    })
}

pub(super) fn update_device(
    profile: &Path,
    migrate: bool,
    values: DevicePreferences,
) -> Result<DevicePreferences, ChatError> {
    let incoming = validate_device(values)?;
    let _lock = acquire(profile)?;
    let (mut stored, exists) = read_stored(profile)?;
    let mut changed = false;
    let apply =
        |slot: &mut Option<DialogLocale>, next: Option<DialogLocale>, changed: &mut bool| {
            if let Some(value) = next
                && (!migrate || slot.is_none())
                && slot.as_ref() != Some(&value)
            {
                *slot = Some(value);
                *changed = true;
            }
        };
    apply(&mut stored.device.locale, incoming.locale, &mut changed);
    if let Some(theme) = incoming.theme
        && (!migrate || stored.device.theme.is_none())
        && stored.device.theme.as_deref() != Some(theme.as_str())
    {
        stored.device.theme = Some(theme);
        changed = true;
    }
    if let Some(favorites) = incoming.favorites
        && (!migrate || stored.device.favorites.is_none())
        && stored.device.favorites.as_ref() != Some(&favorites)
    {
        stored.device.favorites = Some(favorites);
        changed = true;
    }
    if changed || !exists {
        save_stored(profile, &stored)?;
    }
    Ok(stored.device)
}

pub(super) fn update_model(
    profile: &Path,
    owner: &str,
    selection: Option<ModelPreference>,
) -> Result<SavedModel, ChatError> {
    library::check_owner(owner)?;
    let validated = selection.map(validate_selection).transpose()?;
    if validated.is_none() {
        if !profile.is_absolute() {
            return Err(ChatError::ChatUnavailable);
        }
        match check_dir(profile, PROFILE_MODE_MASK) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(SavedModel { selection: None });
            }
            Err(_) => return Err(ChatError::ChatUnavailable),
        }
        let (stored, _) = read_stored(profile)?;
        return Ok(SavedModel {
            selection: stored.models.get(owner).cloned(),
        });
    }
    let _lock = acquire(profile)?;
    let (mut stored, _) = read_stored(profile)?;
    let next = validated.unwrap();
    if stored.models.get(owner) != Some(&next) {
        stored.models.insert(owner.to_owned(), next.clone());
        save_stored(profile, &stored)?;
    }
    Ok(SavedModel {
        selection: Some(next),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_model() -> String {
        serde_json::json!(["pi", "google-antigravity", "example"]).to_string()
    }

    #[test]
    fn imports_legacy_values_once_patches_fields_and_keeps_profiles_separate() {
        let root = tempfile::tempdir().unwrap();
        let dev = root.path().join(".kipivo-dev");
        let prod = root.path().join(".kipivo");
        let model = sample_model();
        let initial = DevicePreferences {
            locale: Some(DialogLocale::English),
            theme: None,
            favorites: Some(vec![model.clone(), model.clone()]),
        };
        assert_eq!(
            update_device(&dev, true, initial.clone()).unwrap(),
            DevicePreferences {
                locale: Some(DialogLocale::English),
                theme: None,
                favorites: Some(vec![model.clone()]),
            }
        );
        update_device(
            &dev,
            false,
            DevicePreferences {
                locale: Some(DialogLocale::Chinese),
                theme: None,
                favorites: None,
            },
        )
        .unwrap();
        update_device(
            &dev,
            false,
            DevicePreferences {
                locale: None,
                theme: None,
                favorites: Some(vec![]),
            },
        )
        .unwrap();
        // Migration must fill missing theme without overwriting newer locale or favorites.
        assert_eq!(
            update_device(
                &dev,
                true,
                DevicePreferences {
                    locale: Some(DialogLocale::English),
                    theme: Some("dark".into()),
                    favorites: Some(vec![model]),
                },
            )
            .unwrap(),
            DevicePreferences {
                locale: Some(DialogLocale::Chinese),
                theme: Some("dark".into()),
                favorites: Some(vec![]),
            }
        );
        assert_eq!(
            update_device(&prod, true, DevicePreferences::default()).unwrap(),
            DevicePreferences::default()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::symlink_metadata(dev.join(FILE_NAME)).unwrap();
            assert_eq!(meta.permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn model_preferences_are_isolated_per_owner_and_validate_inputs() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join(".kipivo-dev");
        let owner_a = "a".repeat(64);
        let owner_b = "b".repeat(64);
        let selection = ModelPreference {
            model: sample_model(),
            effort: Some("high".into()),
            fast: false,
        };
        assert_eq!(
            update_model(&profile, &owner_a, Some(selection.clone())).unwrap(),
            SavedModel {
                selection: Some(selection.clone())
            }
        );
        assert_eq!(
            update_model(&profile, "guest", None).unwrap(),
            SavedModel { selection: None }
        );
        assert_eq!(
            update_model(&profile, &owner_b, None).unwrap(),
            SavedModel { selection: None }
        );
        assert_eq!(
            update_model(&profile, &owner_a, None).unwrap(),
            SavedModel {
                selection: Some(selection.clone())
            }
        );
        for bad_owner in ["device", "temporary", "../guest", &"a".repeat(65)] {
            assert_eq!(
                update_model(&profile, bad_owner, Some(selection.clone())),
                Err(ChatError::ChatUnavailable)
            );
        }
        assert_eq!(
            update_model(
                &profile,
                &owner_a,
                Some(ModelPreference {
                    model: "invalid".into(),
                    effort: None,
                    fast: false,
                }),
            ),
            Err(ChatError::ChatUnavailable)
        );
        assert_eq!(
            update_model(
                &profile,
                &owner_a,
                Some(ModelPreference {
                    model: sample_model(),
                    effort: Some("invalid".into()),
                    fast: false,
                }),
            ),
            Err(ChatError::ChatUnavailable)
        );
        assert_eq!(
            update_model(&profile, &owner_a, None).unwrap(),
            SavedModel {
                selection: Some(selection)
            }
        );
    }

    #[test]
    fn invalid_device_updates_do_not_partially_mutate_stored_preferences() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join(".kipivo-dev");
        update_device(
            &profile,
            false,
            DevicePreferences {
                locale: None,
                theme: Some("light".into()),
                favorites: None,
            },
        )
        .unwrap();
        assert_eq!(
            update_device(
                &profile,
                false,
                DevicePreferences {
                    locale: None,
                    theme: Some("dark".into()),
                    favorites: Some(vec![
                        serde_json::json!(["generic", "local", "example"]).to_string()
                    ]),
                },
            ),
            Err(ChatError::ChatUnavailable)
        );
        assert_eq!(
            update_device(&profile, true, DevicePreferences::default()).unwrap(),
            DevicePreferences {
                locale: None,
                theme: Some("light".into()),
                favorites: None,
            }
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_linked_or_shared_preference_files() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join(".kipivo-dev");
        std::fs::create_dir(&profile).unwrap();
        let other = root.path().join("other");
        std::fs::write(&other, "").unwrap();
        symlink(&other, profile.join(FILE_NAME)).unwrap();
        assert_eq!(
            update_device(&profile, true, DevicePreferences::default()),
            Err(ChatError::ChatUnavailable)
        );
        std::fs::remove_file(profile.join(FILE_NAME)).unwrap();
        update_device(&profile, true, DevicePreferences::default()).unwrap();
        std::fs::set_permissions(
            profile.join(FILE_NAME),
            std::fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        assert_eq!(
            update_device(&profile, true, DevicePreferences::default()),
            Err(ChatError::ChatUnavailable)
        );
    }
}
