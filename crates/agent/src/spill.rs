//! Session-scoped spill store for oversized tool outputs (`read_output` paging).

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

pub const DEFAULT_INLINE_LIMIT_BYTES: usize = 32 * 1024;
const MAX_SPILL_FILES: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub enum SpillOutcome {
    Inline(String),
    Spilled {
        id: String,
        total_bytes: usize,
        preview: String,
    },
}

pub struct SpillStore {
    dir: PathBuf,
    inline_limit: usize,
    next_id: usize,
    files: HashMap<String, PathBuf>,
}

impl SpillStore {
    pub fn new(dir: PathBuf, inline_limit: usize) -> Result<Self, String> {
        fs::create_dir_all(&dir).map_err(|e| format!("cannot create spill dir: {e}"))?;
        Ok(Self {
            dir,
            inline_limit,
            next_id: 0,
            files: HashMap::new(),
        })
    }

    pub fn store(&mut self, content: &str) -> Result<SpillOutcome, String> {
        if content.len() <= self.inline_limit {
            return Ok(SpillOutcome::Inline(content.to_string()));
        }
        if self.files.len() >= MAX_SPILL_FILES {
            return Err("spill store capacity reached".into());
        }
        self.next_id += 1;
        let id = format!("out_{}", self.next_id);
        let path = self.dir.join(format!("{id}.txt"));
        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&path)
            .map_err(|e| format!("cannot create spill file: {e}"))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("cannot write spill file: {e}"))?;
        self.files.insert(id.clone(), path);

        let mut preview_end = self.inline_limit.min(content.len());
        while preview_end > 0 && !content.is_char_boundary(preview_end) {
            preview_end -= 1;
        }
        Ok(SpillOutcome::Spilled {
            id,
            total_bytes: content.len(),
            preview: content[..preview_end].to_string(),
        })
    }

    pub fn read_page(
        &self,
        id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<(String, bool), String> {
        let path = self
            .files
            .get(id)
            .ok_or_else(|| "unknown spill output id".to_string())?;
        let text = fs::read_to_string(path).map_err(|e| format!("cannot read spill file: {e}"))?;
        if offset >= text.len() {
            return Ok((String::new(), false));
        }
        let mut start = offset;
        while start < text.len() && !text.is_char_boundary(start) {
            start += 1;
        }
        let mut end = (start + limit).min(text.len());
        while end > start && !text.is_char_boundary(end) {
            end -= 1;
        }
        Ok((text[start..end].to_string(), end < text.len()))
    }
}

impl Drop for SpillStore {
    fn drop(&mut self) {
        for path in self.files.values() {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spills_oversized_output_and_pages_cleanly() {
        let dir = std::env::temp_dir().join(format!("kipivo-spill-test-{}", std::process::id()));
        let mut store = SpillStore::new(dir.clone(), 16).unwrap();

        assert_eq!(
            store.store("short").unwrap(),
            SpillOutcome::Inline("short".into())
        );

        let SpillOutcome::Spilled {
            id,
            total_bytes,
            preview,
        } = store.store("0123456789abcdefghijklmnopqrstuvwxyz").unwrap()
        else {
            panic!("expected spill");
        };
        assert_eq!(total_bytes, 36);
        assert_eq!(preview, "0123456789abcdef");

        let (page1, more1) = store.read_page(&id, 16, 10).unwrap();
        assert_eq!(page1, "ghijklmnop");
        assert!(more1);

        let (page2, more2) = store.read_page(&id, 26, 20).unwrap();
        assert_eq!(page2, "qrstuvwxyz");
        assert!(!more2);

        drop(store);
        let _ = fs::remove_dir_all(&dir);
    }
}
