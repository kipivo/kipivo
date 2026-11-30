use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Seek},
    path::{Component, Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use glob::{MatchOptions, Pattern};
use rustix::fs::{Dir, FileType, Mode, OFlags, open, openat};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::{attachments::AttachmentClient, git, process};

const MAX_IMAGE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_IMAGES: usize = 10;
const MAX_SCAN_ENTRIES: usize = 8_192;
const MAX_DEPTH: usize = 12;
const MAX_COMMAND_SECONDS: u64 = 120;
const DIRECTORY_FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

#[derive(Deserialize)]
pub(super) struct PreviewConfig {
    before_cmd: Option<String>,
    after_cmd: Option<String>,
    glob: String,
    timeout_secs: Option<u64>,
}

struct ImageFile {
    file: File,
    mime: &'static str,
}

#[derive(Serialize)]
struct PreviewManifest {
    items: Vec<PreviewItem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewItem {
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_file_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after_file_id: Option<String>,
}

pub(super) struct PreviewWorktree {
    repo: PathBuf,
    path: PathBuf,
}

impl PreviewWorktree {
    pub(super) fn new(repo: &Path, run_worktree: &Path) -> Self {
        Self {
            repo: repo.to_owned(),
            path: run_worktree.with_file_name(format!("preview-{}", uuid::Uuid::now_v7())),
        }
    }

    pub(super) async fn cleanup(self) {
        if self.path.symlink_metadata().is_ok() {
            let _ = git::remove_detached_worktree(&self.repo, &self.path).await;
        }
    }
}

impl PreviewConfig {
    pub(super) async fn capture(
        &self,
        base: &PreviewWorktree,
        base_sha: &str,
        after: &Path,
        client: &AttachmentClient,
        run_id: &str,
        cancel: &CancellationToken,
    ) -> Result<Option<String>> {
        let pattern = ImagePattern::new(&self.glob)?;
        let timeout = Duration::from_secs(
            self.timeout_secs
                .unwrap_or(60)
                .clamp(1, MAX_COMMAND_SECONDS),
        );
        git::add_detached_worktree(&base.repo, &base.path, base_sha).await?;
        let before = capture_images(
            &base.path,
            self.before_cmd.as_deref(),
            pattern.clone(),
            timeout,
            cancel,
        )
        .await
        .unwrap_or_default();
        let after = capture_images(after, self.after_cmd.as_deref(), pattern, timeout, cancel)
            .await
            .unwrap_or_default();
        if cancel.is_cancelled() {
            return Ok(None);
        }
        upload_manifest(before, after, client, run_id).await
    }
}

async fn capture_images(
    worktree: &Path,
    command: Option<&str>,
    pattern: ImagePattern,
    timeout: Duration,
    cancel: &CancellationToken,
) -> Result<BTreeMap<String, ImageFile>> {
    let worktree = worktree.to_owned();
    if let Some(source) = command {
        ensure!(
            worktree.canonicalize()? == worktree,
            "preview worktree path changed"
        );
        let mut command = process::command("/bin/sh", &worktree);
        command.args(["-c", source]);
        let result = process::run(command, None, 4096, timeout, cancel).await;
        ensure!(
            result.is_ok_and(|output| output.status.success()),
            "preview command did not finish successfully"
        );
    }
    let scan_cancel = cancel.child_token();
    let cancelled = scan_cancel.clone().drop_guard();
    let scan = tokio::task::spawn_blocking(move || pattern.collect(&worktree, &scan_cancel));
    let result = tokio::time::timeout(timeout, scan).await??;
    drop(cancelled);
    result
}

async fn upload_manifest(
    mut before: BTreeMap<String, ImageFile>,
    mut after: BTreeMap<String, ImageFile>,
    client: &AttachmentClient,
    run_id: &str,
) -> Result<Option<String>> {
    let labels: BTreeSet<_> = before.keys().chain(after.keys()).cloned().collect();
    let mut labels: Vec<_> = labels.into_iter().collect();
    labels.sort_by_key(|label| !(before.contains_key(label) && after.contains_key(label)));
    let mut items = Vec::new();
    let mut remaining = MAX_IMAGES;
    for label in labels {
        let mut ids = [None, None];
        for (file, id) in [before.remove(&label), after.remove(&label)]
            .into_iter()
            .zip(&mut ids)
        {
            if remaining == 0 {
                break;
            }
            let Some(file) = file else { continue };
            let mime = file.mime;
            let Some(bytes) = tokio::task::spawn_blocking(move || file.read()).await? else {
                continue;
            };
            remaining -= 1;
            let name = label.rsplit('/').next().unwrap_or(&label);
            *id = client
                .upload_preview_asset(run_id, name, mime, bytes)
                .await
                .ok();
        }
        let [before_file_id, after_file_id] = ids;
        if before_file_id.is_some() || after_file_id.is_some() {
            items.push(PreviewItem {
                label,
                before_file_id,
                after_file_id,
            });
        }
        if remaining == 0 {
            break;
        }
    }
    if items.is_empty() {
        return Ok(None);
    }
    Ok(Some(serde_json::to_string(&PreviewManifest { items })?))
}

impl ImageFile {
    fn read(self) -> Option<Vec<u8>> {
        let mut bytes = Vec::new();
        self.file
            .take(MAX_IMAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > MAX_IMAGE_BYTES {
            return None;
        }
        Self::matches_signature(self.mime, &bytes).then_some(bytes)
    }

    fn open(file: File, mime: &'static str) -> Option<Self> {
        let mut file = file;
        let mut header = [0; 12];
        let len = file.read(&mut header).ok()?;
        if !Self::matches_signature(mime, &header[..len]) {
            return None;
        }
        file.rewind().ok()?;
        Some(Self { file, mime })
    }

    fn matches_signature(mime: &str, bytes: &[u8]) -> bool {
        match mime {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        }
    }
}

#[derive(Clone)]
struct ImagePattern {
    prefix: Vec<String>,
    pattern: Pattern,
    depth: usize,
}

impl ImagePattern {
    fn new(value: &str) -> Result<Self> {
        let parts = value.split('/').collect::<Vec<_>>();
        ensure!(
            !value.is_empty()
                && value.len() <= 512
                && !value.contains(['\\', '\0'])
                && parts.len() <= MAX_DEPTH
                && parts
                    .iter()
                    .all(|part| !matches!(*part, "" | "." | ".." | ".git")),
            "preview glob must stay inside its worktree"
        );
        let prefix = parts[..parts.len() - 1]
            .iter()
            .take_while(|part| !part.contains(['*', '?', '[']))
            .map(|part| (*part).to_owned())
            .collect();
        let depth = if parts.contains(&"**") {
            MAX_DEPTH
        } else {
            parts.len()
        };
        Ok(Self {
            prefix,
            pattern: Pattern::new(value)?,
            depth,
        })
    }

    fn collect(
        &self,
        worktree: &Path,
        cancel: &CancellationToken,
    ) -> Result<BTreeMap<String, ImageFile>> {
        ensure!(
            worktree.is_absolute(),
            "preview worktree path must be absolute"
        );
        let mut dir = open("/", DIRECTORY_FLAGS, Mode::empty())?;
        for part in worktree.components() {
            match part {
                Component::RootDir => {}
                Component::Normal(part) => {
                    dir = openat(&dir, part, DIRECTORY_FLAGS, Mode::empty())?
                }
                _ => anyhow::bail!("invalid preview worktree path"),
            }
        }
        for part in &self.prefix {
            let Ok(next) = openat(&dir, part.as_str(), DIRECTORY_FLAGS, Mode::empty()) else {
                return Ok(BTreeMap::new());
            };
            dir = next;
        }
        let mut scan = Scan {
            pattern: self,
            remaining: MAX_SCAN_ENTRIES,
            images: BTreeMap::new(),
            cancel,
        };
        scan.directory(dir, &self.prefix.join("/"), self.prefix.len())?;
        Ok(scan.images)
    }
}

struct Scan<'a> {
    pattern: &'a ImagePattern,
    remaining: usize,
    images: BTreeMap<String, ImageFile>,
    cancel: &'a CancellationToken,
}

impl Scan<'_> {
    fn directory(&mut self, dir: rustix::fd::OwnedFd, prefix: &str, depth: usize) -> Result<()> {
        let mut entries = Dir::read_from(&dir)?;
        while self.remaining > 0 && self.images.len() < MAX_IMAGES && !self.cancel.is_cancelled() {
            let Some(entry) = entries.read() else { break };
            self.remaining -= 1;
            let entry = entry.context("read preview directory")?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            if matches!(name, "." | ".." | ".git") || name.chars().any(char::is_control) {
                continue;
            }
            let label = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            if label.encode_utf16().count() > 240 {
                continue;
            }
            if depth + 1 < self.pattern.depth
                && matches!(entry.file_type(), FileType::Directory | FileType::Unknown)
                && let Ok(subdir) = openat(&dir, name, DIRECTORY_FLAGS, Mode::empty())
            {
                self.directory(subdir, &label, depth + 1)?;
                continue;
            }
            if !self.pattern.pattern.matches_with(
                &label,
                MatchOptions {
                    require_literal_separator: true,
                    ..MatchOptions::default()
                },
            ) {
                continue;
            }
            let mime = match name
                .rsplit_once('.')
                .map(|(_, ext)| ext.to_ascii_lowercase())
                .as_deref()
            {
                Some("png") => "image/png",
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                _ => continue,
            };
            let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
            if let Ok(fd) = openat(&dir, name, flags, Mode::empty()) {
                let file = File::from(fd);
                if file.metadata().is_ok_and(|metadata| {
                    metadata.is_file() && (1..=MAX_IMAGE_BYTES).contains(&metadata.len())
                }) && let Some(image) = ImageFile::open(file, mime)
                {
                    self.images.insert(label, image);
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
