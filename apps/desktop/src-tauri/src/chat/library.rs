//! A single, opt-in local history file. No filename or directory comes from the WebView.
use super::ChatError;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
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

fn regular(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_file() && info.len() <= MAX_BYTES => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

fn read(path: &Path) -> io::Result<Stored> {
    if !regular(path)? {
        return Ok(Stored {
            revision: String::new(),
            content: None,
        });
    }
    let mut content = String::new();
    fs::File::open(path)?
        .take(MAX_BYTES + 1)
        .read_to_string(&mut content)?;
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

impl Library {
    fn location(&self) -> Result<PathBuf, ChatError> {
        self.0
            .as_ref()
            .map(|root| root.join("history-v1"))
            .ok_or(ChatError::ChatUnavailable)
    }

    pub fn load(&self) -> Result<Stored, ChatError> {
        let dir = self.location()?;
        if dir.is_symlink() {
            return Err(ChatError::ChatUnavailable);
        }
        read(&dir.join("conversations.json")).map_err(|_| ChatError::ChatUnavailable)
    }

    pub fn save(&self, expected: &str, content: Option<&str>) -> Result<String, ChatError> {
        let dir = self.location()?;
        let unavailable = |_: io::Error| ChatError::ChatUnavailable;
        if dir.is_symlink() || content.is_some_and(|s| s.is_empty() || s.len() as u64 > MAX_BYTES) {
            return Err(ChatError::ChatUnavailable);
        }
        let mut options = fs::DirBuilder::new();
        options.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            options.mode(0o700);
        }
        options.create(&dir).map_err(unavailable)?;
        let lock_path = dir.join(".lock");
        regular(&lock_path).map_err(unavailable)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path)
            .map_err(unavailable)?;
        lock.try_lock().map_err(|_| ChatError::ChatBusy)?;
        let file = dir.join("conversations.json");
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
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(unavailable)?;
        tmp.write_all(value.as_bytes()).map_err(unavailable)?;
        tmp.as_file().sync_all().map_err(unavailable)?;
        tmp.persist(file).map_err(|_| ChatError::ChatUnavailable)?;
        Ok(revision(value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_is_conditional_and_removing_one_profile_leaves_another_intact() {
        let dir = tempfile::tempdir().unwrap();
        let a = Library(Some(dir.path().join("a")));
        let b = Library(Some(dir.path().join("b")));
        let data = r#"{"version":1,"threads":[],"projects":[]}"#;
        assert!(a.load().unwrap().content.is_none());
        let id = a.save("", Some(data)).unwrap();
        b.save("", Some(data)).unwrap();
        assert_eq!(a.save("", Some(data)), Err(ChatError::ChatBusy));
        assert!(a.save(&id, Some("{}")).is_err());
        assert_eq!(a.load().unwrap().revision, id);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(a.location().unwrap().join("conversations.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o077,
                0
            );
        }
        assert_eq!(a.save(&id, None).unwrap(), "");
        assert!(a.load().unwrap().content.is_none());
        assert_eq!(b.load().unwrap().content.as_deref(), Some(data));
    }
}
