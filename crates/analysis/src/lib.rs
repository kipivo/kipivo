//! Project-local, read-only code analysis. A reader keeps symbol metadata for
//! one root. Callers supply optional version-control hints for ranking.
#![forbid(unsafe_code)]

mod catalog;
mod context;
mod index;
mod search;
mod structure;

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use index::Index;
pub use structure::{run_map, run_outline};

pub struct Project {
    root: PathBuf,
    index: Index,
}

impl Project {
    pub fn new(root: impl AsRef<Path>) -> Self {
        Self {
            root: root.as_ref().to_path_buf(),
            index: Index::default(),
        }
    }

    /// Only a valid project_context query needs the current changed paths.
    pub fn query(
        &mut self,
        operation: &str,
        input: &str,
        changed_paths: impl FnOnce() -> HashSet<String>,
    ) -> Result<Vec<u8>, String> {
        search::execute(&mut self.index, &self.root, operation, input, changed_paths)
    }

    pub fn outline(&mut self, path: &str) -> Result<String, String> {
        structure::outline(
            &mut self.index,
            &self.root,
            path,
            structure::DEFAULT_MAX_BYTES,
        )
    }

    pub fn map(&mut self, path: &str) -> Result<String, String> {
        structure::map(
            &mut self.index,
            &self.root,
            path,
            structure::DEFAULT_MAX_FILES,
            structure::DEFAULT_MAX_BYTES,
        )
    }
}
