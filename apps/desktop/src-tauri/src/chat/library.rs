//! Opt-in local history. Every read and write is bound to its original owner.
use super::ChatError;
use crate::private_fs::{
    PROFILE_MODE_MASK, check_dir, ensure_dir, lock_file, open_private_file, write_atomic,
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Clone)]
pub struct Library(pub Option<PathBuf>);

#[derive(serde::Serialize, specta::Type, Debug, PartialEq)]
pub struct Stored {
    pub revision: String,
    pub content: Option<String>,
}

fn read(path: &Path) -> io::Result<Stored> {
    let Some(file) = open_private_file(path, false, Some(MAX_BYTES))? else {
        return Ok(Stored {
            revision: String::new(),
            content: None,
        });
    };
    let mut content = String::new();
    file.take(MAX_BYTES + 1).read_to_string(&mut content)?;
    if content.len() as u64 > MAX_BYTES {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(Stored {
        revision: revision(&content),
        content: Some(content),
    })
}

fn revision(value: &str) -> String {
    crate::chat::session::hex(Sha256::digest(value.as_bytes()))
}

// Only a fixed guest slot or a SHA-256 digest can appear in a filename.
// The old conversations.json has no verified owner and is never reassigned.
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
        let dir = self.location()?;
        match check_dir(&dir, PROFILE_MODE_MASK) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Ok(Stored {
                    revision: String::new(),
                    content: None,
                });
            }
            Err(_) => return Err(ChatError::ChatUnavailable),
        }
        read(&dir.join(format!("{owner}.json"))).map_err(|_| ChatError::ChatUnavailable)
    }

    pub fn save(
        &self,
        owner: &str,
        expected: &str,
        content: Option<&str>,
    ) -> Result<String, ChatError> {
        check_owner(owner)?;
        let dir = self.location()?;
        let unavailable = |_: io::Error| ChatError::ChatUnavailable;
        if content.is_some_and(|s| s.is_empty() || s.len() as u64 > MAX_BYTES) {
            return Err(ChatError::ChatUnavailable);
        }
        ensure_dir(&dir, PROFILE_MODE_MASK, true).map_err(unavailable)?;
        let lock_path = dir.join(format!(".{owner}.lock"));
        let _lock = lock_file(&lock_path).map_err(|error| {
            if error.kind() == io::ErrorKind::WouldBlock {
                ChatError::ChatBusy
            } else {
                ChatError::ChatUnavailable
            }
        })?;
        let file = dir.join(format!("{owner}.json"));
        let previous = read(&file).map_err(unavailable)?;
        if previous.revision != expected {
            return Err(ChatError::ChatBusy);
        }
        let Some(value) = content else {
            if previous.content.is_some() {
                fs::remove_file(file).map_err(unavailable)?;
            }
            return Ok(String::new());
        };
        let data: serde_json::Value =
            serde_json::from_str(value).map_err(|_| ChatError::ChatUnavailable)?;
        if data["version"] != 1 || !data["threads"].is_array() || !data["projects"].is_array() {
            return Err(ChatError::ChatUnavailable);
        }
        write_atomic(&dir, &file, value.as_bytes()).map_err(unavailable)?;
        Ok(revision(value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_is_conditional_and_removing_one_profile_leaves_another_intact() {
        let dir = tempfile::tempdir().unwrap();
        let library = Library(Some(dir.path().to_owned()));
        let a = &"a".repeat(64);
        let b = &"b".repeat(64);
        fs::create_dir(library.location().unwrap()).unwrap();
        let legacy = library.location().unwrap().join("conversations.json");
        fs::write(&legacy, "unassigned").unwrap();
        let data = r#"{"version":1,"threads":[],"projects":[]}"#;
        assert!(library.load(a).unwrap().content.is_none());
        let id = library.save(a, "", Some(data)).unwrap();
        assert_eq!(library.load(b).unwrap().content, None);
        assert_eq!(library.load("guest").unwrap().content, None);
        library.save(b, "", Some(data)).unwrap();
        library.save("guest", "", Some(data)).unwrap();
        assert_eq!(library.save(a, "", Some(data)), Err(ChatError::ChatBusy));
        assert!(library.save(a, &id, Some("{}")).is_err());
        assert_eq!(library.load(a).unwrap().revision, id);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(library.location().unwrap().join(format!("{a}.json")))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o077,
                0
            );
        }
        assert_eq!(library.save(a, &id, None).unwrap(), "");
        assert!(library.load(a).unwrap().content.is_none());
        assert_eq!(library.load(b).unwrap().content.as_deref(), Some(data));
        assert_eq!(
            library.load("guest").unwrap().content.as_deref(),
            Some(data)
        );
        assert_eq!(fs::read_to_string(legacy).unwrap(), "unassigned");
    }

    #[test]
    fn an_invalid_or_unverified_owner_cannot_read_or_write_history() {
        let dir = tempfile::tempdir().unwrap();
        let library = Library(Some(dir.path().to_owned()));
        for owner in [
            "",
            "temporary",
            "conversations",
            "guest.json",
            "../guest",
            &"a".repeat(63),
            &"A".repeat(64),
            &"g".repeat(64),
        ] {
            assert_eq!(library.load(owner), Err(ChatError::ChatUnavailable));
            assert_eq!(
                library.save(owner, "", None),
                Err(ChatError::ChatUnavailable)
            );
        }
        assert!(!library.location().unwrap().exists());
    }

    #[cfg(unix)]
    #[test]
    fn history_rejects_symlinks_and_shared_permissions() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let dir = tempfile::tempdir().unwrap();
        let library = Library(Some(dir.path().to_owned()));
        let data = r#"{"version":1,"threads":[],"projects":[]}"#;
        let id = library.save("guest", "", Some(data)).unwrap();
        let file = library.location().unwrap().join("guest.json");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(library.load("guest"), Err(ChatError::ChatUnavailable));
        assert_eq!(
            library.save("guest", &id, Some(data)),
            Err(ChatError::ChatUnavailable)
        );
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        let copy = dir.path().join("copy.json");
        fs::write(&copy, data).unwrap();
        fs::remove_file(&file).unwrap();
        symlink(&copy, &file).unwrap();
        assert_eq!(library.load("guest"), Err(ChatError::ChatUnavailable));
    }
}
