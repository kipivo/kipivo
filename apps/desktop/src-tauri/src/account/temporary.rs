//! An explicit local development substitute for an unavailable OS credential store.
use std::{
    fs::File,
    io::{Read, Seek, Write},
};

use super::{AccountError, Backend, Result, Slot};

#[derive(Default)]
pub(super) struct Temporary(Option<File>);

pub(super) fn select(identifier: &str, origin: Option<&str>, mode: Option<&str>) -> Backend {
    if mode == Some("temporary")
        && identifier.ends_with(".dev")
        && origin
            .and_then(|site| tauri::Url::parse(site).ok())
            .is_some_and(|url| matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        eprintln!("Kipivo Dev is using a temporary credential file for this process.");
        Backend::Temporary(Temporary::default())
    } else {
        Backend::Keyring
    }
}

impl Slot for Temporary {
    fn read(&mut self) -> Result<Option<String>> {
        let Some(file) = &mut self.0 else {
            return Ok(None);
        };
        let mut value = String::new();
        file.rewind()
            .and_then(|_| file.read_to_string(&mut value))
            .map_err(|_| AccountError::Storage)?;
        Ok(Some(value))
    }

    fn write(&mut self, value: &str) -> Result<()> {
        // No reusable pathname. The OS removes the file on last close, including process exit.
        let mut file = tempfile::tempfile().map_err(|_| AccountError::Storage)?;
        file.write_all(value.as_bytes())
            .map_err(|_| AccountError::Storage)?;
        self.0 = Some(file);
        Ok(())
    }

    fn clear(&mut self) -> Result<()> {
        self.0 = None;
        Ok(())
    }
}
