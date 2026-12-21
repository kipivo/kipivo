//! Process-scoped file for explicit local development tests.
use super::{AccountError, Result, Slot};
use std::{
    fs::File,
    io::{Read, Seek, Write},
};

#[derive(Default)]
pub(super) struct Temporary(Option<File>);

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
