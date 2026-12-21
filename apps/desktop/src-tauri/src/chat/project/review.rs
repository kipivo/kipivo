use super::{Inspection, MAX_FILE, MAX_PATCH, safe_root, valid_path};
use crate::chat::ChatError;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
#[cfg(unix)]
mod anchored;

const STALE: ChatError = ChatError::AccessRequired;

pub(in crate::chat) struct Proposal {
    root: PathBuf,
    pub(in crate::chat) path: String,
    identity: String,
    before: String,
    after: String,
    pub(in crate::chat) revision: String,
}

pub(super) fn read(
    root: &Path,
    path: &str,
) -> Result<(String, fs::Permissions, String), ChatError> {
    safe_root(root)?;
    if !valid_path(path) {
        return Err(STALE);
    }
    let mut target = root.to_path_buf();
    for component in path.split('/') {
        target.push(component);
        if target.is_symlink() || target.canonicalize().map_err(|_| STALE)? != target {
            return Err(STALE);
        }
    }
    #[cfg(unix)]
    let file = anchored::open(root, path)?;
    #[cfg(not(unix))]
    let file = fs::File::open(&target).map_err(|_| STALE)?;
    let meta = file.metadata().map_err(|_| STALE)?;
    if !meta.is_file() || meta.len() > MAX_FILE || meta.permissions().readonly() {
        return Err(STALE);
    }
    let modified = meta.modified().map_err(|_| STALE)?;
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 || meta.mode() & 0o6000 != 0 {
            return Err(STALE);
        }
        format!("{}:{}:{}:{modified:?}", meta.dev(), meta.ino(), meta.mode())
    };
    #[cfg(not(unix))]
    let identity = format!("{modified:?}");
    let mut text = String::new();
    file.take(MAX_FILE + 1)
        .read_to_string(&mut text)
        .map_err(|_| STALE)?;
    if text.len() as u64 > MAX_FILE || text.contains('\0') {
        return Err(STALE);
    }
    Ok((text, meta.permissions(), identity))
}

impl Proposal {
    pub(in crate::chat) fn matches(&self, expected: &str) -> bool {
        self.revision == expected
    }

    // Only the literal contents of one existing project file can change. Recompute
    // the displayed diff from the actual replacement, including any relocated hunk.
    pub(in crate::chat) fn prepare(
        root: &Path,
        version: u64,
        input: &str,
    ) -> Result<Self, ChatError> {
        if input.len() > MAX_PATCH
            || !input.starts_with("--- a/")
            || input.contains('\0')
            || input.lines().filter(|l| l.starts_with("--- ")).count() != 1
            || input.lines().filter(|l| l.starts_with("+++ ")).count() != 1
            || input.lines().filter(|l| l.starts_with("@@ ")).count() > 64
        {
            return Err(STALE);
        }
        let patch = diffy::Patch::from_str(input).map_err(|_| STALE)?;
        let path = patch
            .original()
            .and_then(|p| p.strip_prefix("a/"))
            .ok_or(STALE)?;
        if patch.modified().and_then(|p| p.strip_prefix("b/")) != Some(path) {
            return Err(STALE);
        }
        let (before, _, identity) = read(root, path)?;
        let after = diffy::apply(&before, &patch).map_err(|_| STALE)?;
        if after == before || after.len() as u64 > MAX_FILE {
            return Err(STALE);
        }
        let mut digest = Sha256::new();
        digest.update(version.to_le_bytes());
        for data in [
            root.as_os_str().as_encoded_bytes(),
            path.as_bytes(),
            identity.as_bytes(),
            input.as_bytes(),
            before.as_bytes(),
            after.as_bytes(),
        ] {
            digest.update((data.len() as u64).to_le_bytes());
            digest.update(data);
        }
        let revision = crate::chat::session::hex(digest.finalize());
        Ok(Self {
            root: root.to_owned(),
            identity,
            path: path.to_owned(),
            before,
            after,
            revision,
        })
    }

    pub(super) fn preview(self) -> Result<Inspection, ChatError> {
        let mut options = diffy::DiffOptions::new();
        options
            .set_original_filename(format!("a/{}", self.path))
            .set_modified_filename(format!("b/{}", self.path));
        let text = options.create_patch(&self.before, &self.after).to_string();
        if text.len() > MAX_PATCH {
            return Err(STALE);
        }
        Ok(Inspection::Preview {
            path: self.path,
            text,
            revision: self.revision,
        })
    }

    pub(in crate::chat) fn commit(self) -> Result<(), ChatError> {
        let (current, mode, identity) = read(&self.root, &self.path)?;
        if current != self.before || self.identity != identity {
            return Err(STALE);
        }
        let stage = |mut file: &fs::File| {
            file.write_all(self.after.as_bytes()).map_err(|_| STALE)?;
            file.set_permissions(mode.clone()).map_err(|_| STALE)?;
            file.sync_all().map_err(|_| STALE)?;
            if read(&self.root, &self.path)? != (self.before, mode, identity) {
                return Err(STALE);
            }
            Ok(())
        };
        #[cfg(unix)]
        {
            anchored::replace(&self.root, &self.path, stage)
        }
        #[cfg(not(unix))]
        {
            let target = self.root.join(&self.path);
            let file = tempfile::NamedTempFile::new_in(target.parent().ok_or(STALE)?)
                .map_err(|_| STALE)?;
            stage(file.as_file())?;
            file.persist(target).map_err(|_| STALE)?;
            Ok(())
        }
    }
}
