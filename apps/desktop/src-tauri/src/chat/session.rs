//! Native workspace selection and exclusive process ownership.
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};

use kipivo_agent::{AgentError, ChatAccess, Frame, Job, Launch};
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, watch};

pub(super) fn hex(value: impl AsRef<[u8]>) -> String {
    use std::fmt::Write;
    value
        .as_ref()
        .iter()
        .fold(String::with_capacity(64), |mut s, b| {
            let _ = write!(&mut s, "{b:02x}");
            s
        })
}

// A display label is not an identity. Paths stay in the host, even when two projects
// have identical names. A saved ID cannot authorize a folder after a reload.
pub(super) fn project_key(path: &std::path::Path) -> String {
    hex(Sha256::digest(path.as_os_str().as_encoded_bytes()))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ChatError {
    ChatBusy,
    ChatUnavailable,
    AccessRequired,
    FolderOpenFailed,
    ScratchCreateFailed,
}

#[derive(Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(untagged)]
pub(crate) enum TurnError {
    Chat(ChatError),
    Agent(AgentError),
}

impl From<ChatError> for TurnError {
    fn from(error: ChatError) -> Self {
        Self::Chat(error)
    }
}

struct Active {
    id: u32,
    may_write: bool,
    input: Option<mpsc::Sender<String>>,
    cancel: watch::Sender<bool>,
    stopped: watch::Sender<bool>,
}

impl Active {
    fn stop(&self) -> watch::Receiver<bool> {
        let stopped = self.stopped.subscribe();
        let _ = self.cancel.send(true);
        stopped
    }
}

#[derive(Default)]
struct State {
    workspace: Option<String>,
    folder: Option<PathBuf>,
    picked: std::collections::BTreeMap<String, PathBuf>,
    access: ChatAccess,
    active: Option<Active>,
    /// Incremented whenever the active conversation, workspace, folder or review state resets.
    /// Used by read-only project inspection and patch preview validation so active turns
    /// and interactive writes do not spuriously invalidate concurrent inspections.
    chat_epoch: u64,
    /// Incremented on every conversation or turn activity that invalidates pending dialogs
    /// or interactive selections.
    selection_epoch: u64,
    closing: bool,
}

impl State {
    fn advance_chat(&mut self) {
        self.chat_epoch += 1;
        self.selection_epoch += 1;
    }

    fn reset(&mut self, folder: Option<PathBuf>) -> Result<Option<String>, ChatError> {
        if self.active.is_some() || self.closing {
            return Err(ChatError::ChatBusy);
        }
        self.advance_chat();
        self.folder = folder;
        self.access = ChatAccess::ReadOnly;
        Ok(self.folder.as_ref().map(|path| {
            path.file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_else(|| std::path::MAIN_SEPARATOR_STR.into())
        }))
    }
}

// The native callback holds this permit even after its WebView disappears.
pub(super) struct Selection {
    selection_epoch: u64,
    _permit: tokio::sync::OwnedMutexGuard<()>,
}

#[derive(Default)]
pub struct Session {
    pub(super) profile: Option<PathBuf>,
    picker: Arc<tokio::sync::Mutex<()>>,
    state: Mutex<State>,
}

pub(super) enum Close {
    Allow,
    Waiting,
    AfterTurn(watch::Receiver<bool>),
}

// Release the process slot after the process future drops, including on task abort.
struct Lease<'a> {
    state: &'a Mutex<State>,
    stopped: bool,
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(active) = state.active.take() {
            let _ = active.stopped.send(self.stopped);
        }
    }
}

impl Session {
    pub fn new(profile: Option<PathBuf>) -> Self {
        Self {
            profile,
            ..Self::default()
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, State>, ChatError> {
        self.state.lock().map_err(|_| ChatError::ChatUnavailable)
    }

    pub(super) fn selected_folder(&self) -> Result<Option<PathBuf>, ChatError> {
        let state = self.lock()?;
        if state.closing {
            return Err(ChatError::ChatBusy);
        }
        Ok(state.folder.clone())
    }

    pub(super) fn reset(&self, clear_folder: bool) -> Result<Option<String>, ChatError> {
        let mut state = self.lock()?;
        let folder = if clear_folder {
            None
        } else {
            state.folder.clone()
        };
        state.reset(folder)
    }

    pub(super) fn workspace(&self) -> Result<String, ChatError> {
        Ok(self
            .lock()?
            .workspace
            .as_deref()
            .unwrap_or("guest")
            .to_owned())
    }

    // Disarm the old workspace before awaiting its process, including an idle
    // interactive connection. A pending picker or review cannot restore it.
    pub(super) async fn switch_workspace(&self, owner: String) -> Result<(), ChatError> {
        if owner != "temporary" {
            super::library::check_owner(&owner)?;
        }
        let (epoch, stopped) = {
            let mut state = self.lock()?;
            if state.closing {
                return Err(ChatError::ChatBusy);
            }
            state.advance_chat();
            state.workspace = Some(owner);
            state.picked.clear();
            state.folder = None;
            state.access = ChatAccess::ReadOnly;
            let stopped = state.active.as_mut().map(|active| {
                active.input = None;
                active.stop()
            });
            (state.selection_epoch, stopped)
        };
        if let Some(mut stopped) = stopped {
            stopped
                .changed()
                .await
                .map_err(|_| ChatError::ChatUnavailable)?;
        }
        let state = self.lock()?;
        if state.selection_epoch != epoch || state.closing || state.active.is_some() {
            return Err(ChatError::ChatBusy);
        }
        Ok(())
    }

    pub(crate) fn page_started(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.advance_chat();
        state.workspace = None;
        state.picked.clear();
        state.access = ChatAccess::ReadOnly;
        if let Some(active) = state.active.as_ref().filter(|active| active.may_write) {
            active.stop();
        }
    }

    // The native dialog shares the folder picker permit. Never hold the state
    // lock while awaiting a decision, and never apply one to a different chat.
    pub(super) async fn request_access(
        &self,
        access: ChatAccess,
        confirm: impl AsyncFnOnce(PathBuf) -> bool,
    ) -> Result<bool, ChatError> {
        let selection = self.begin_selection()?;
        let folder = {
            let mut state = self.lock()?;
            if state.active.is_some() || state.closing {
                return Err(ChatError::ChatBusy);
            }
            if access == ChatAccess::ReadOnly {
                state.access = access;
                state.selection_epoch += 1;
                return Ok(true);
            }
            state.folder.clone().ok_or(ChatError::AccessRequired)?
        };
        if !confirm(folder).await {
            return Ok(false);
        }
        let mut state = self.lock()?;
        if state.selection_epoch != selection.selection_epoch
            || state.active.is_some()
            || state.closing
        {
            return Err(ChatError::AccessRequired);
        }
        state.access = access;
        state.selection_epoch += 1;
        Ok(true)
    }

    pub(super) fn begin_selection(&self) -> Result<Selection, ChatError> {
        let state = self.lock()?;
        // An interactive process can stay open between requests. Cancelling the native
        // picker must leave that connection and the visible conversation intact.
        if state.closing
            || state
                .active
                .as_ref()
                .is_some_and(|active| active.input.is_none())
        {
            return Err(ChatError::ChatBusy);
        }
        let permit = self
            .picker
            .clone()
            .try_lock_owned()
            .map_err(|_| ChatError::ChatBusy)?;
        Ok(Selection {
            selection_epoch: state.selection_epoch,
            _permit: permit,
        })
    }

    pub(super) async fn select_folder(
        &self,
        selection: Selection,
        path: PathBuf,
    ) -> Result<Option<String>, ChatError> {
        let checked = || {
            let state = self.lock()?;
            if state.selection_epoch != selection.selection_epoch {
                return Err(ChatError::ChatUnavailable);
            }
            Ok(state)
        };
        let stop = checked()?.active.as_ref().map(Active::stop);
        if let Some(mut stopped) = stop {
            stopped
                .changed()
                .await
                .map_err(|_| ChatError::ChatUnavailable)?;
        }
        let mut state = checked()?;
        state.picked.insert(project_key(&path), path.clone());
        state.reset(Some(path))
    }

    pub(super) fn recalled(&self, key: &str) -> Result<PathBuf, ChatError> {
        self.lock()?
            .picked
            .get(key)
            .cloned()
            .ok_or(ChatError::FolderOpenFailed)
    }

    pub(super) fn project(&self, key: &str) -> Result<(PathBuf, u64), ChatError> {
        let state = self.lock()?;
        if state.closing {
            return Err(ChatError::ChatBusy);
        }
        let folder = state
            .folder
            .as_ref()
            .filter(|p| state.picked.get(key) == Some(*p))
            .ok_or(ChatError::FolderOpenFailed)?;
        Ok((folder.clone(), state.chat_epoch))
    }

    // The review is valid only in the same conversation and between turns.
    // Invalidate it on use, even when the final filesystem check rejects it.
    pub(super) fn finish_review(
        &self,
        selection: Selection,
        apply: impl FnOnce() -> Result<(), ChatError>,
    ) -> Result<(), ChatError> {
        let mut state = self.lock()?;
        if state.closing || state.selection_epoch != selection.selection_epoch {
            return Err(ChatError::AccessRequired);
        }
        state.advance_chat();
        apply()
    }

    fn reserve(
        &self,
        id: u32,
        launch: Launch,
    ) -> Result<(Lease<'_>, Option<PathBuf>, Job, watch::Receiver<bool>), ChatError> {
        let mut state = self.lock()?;
        if state.active.is_some() || state.closing {
            return Err(ChatError::ChatBusy);
        }
        let (job, input) = launch.prepare();
        // External processes manage their own permissions and leave the chat grant intact.
        let profile = job.chat_access();
        if let Some(access) = profile {
            if access == ChatAccess::ReadOnly {
                state.access = access;
            } else if state.folder.is_none() || access != state.access {
                return Err(ChatError::AccessRequired);
            }
        }
        let may_write = profile.is_some_and(|access| access != ChatAccess::ReadOnly);
        let (cancel, receiver) = watch::channel(false);
        let (stopped, _) = watch::channel(false);
        state.selection_epoch += 1;
        state.active = Some(Active {
            id,
            may_write,
            input,
            cancel,
            stopped,
        });
        let lease = Lease {
            state: &self.state,
            stopped: true,
        };
        Ok((lease, state.folder.clone(), job, receiver))
    }

    pub(super) async fn run(
        &self,
        id: u32,
        launch: Launch,
        scratch: impl AsyncFnOnce() -> Result<PathBuf, ChatError>,
        mut deliver: impl FnMut(Frame) -> bool + Send,
    ) -> Result<u32, TurnError> {
        let (mut lease, folder, job, mut cancel) = self.reserve(id, launch)?;
        let directory = match folder {
            Some(path) => path,
            None => tokio::select! {
                biased;
                _ = cancel.changed() => return Err(TurnError::Agent(AgentError::Stopped)),
                result = scratch() => result?,
            },
        };
        let mut sent = 0u32;
        let result = kipivo_agent::run(directory, job, self.profile.clone(), cancel, |frame| {
            if sent == u32::MAX || !deliver(frame) {
                return false;
            }
            sent += 1;
            true
        })
        .await;
        lease.stopped = result == Err(AgentError::Stopped);
        result.map(|()| sent).map_err(TurnError::Agent)
    }

    pub(super) fn write(&self, id: u32, line: String) -> Result<(), ChatError> {
        if line.is_empty() || line.len() > 128 * 1024 || line.contains(['\r', '\n', '\0']) {
            return Err(ChatError::ChatUnavailable);
        }
        let mut state = self.lock()?;
        let input = state
            .active
            .as_ref()
            .filter(|active| active.id == id && !state.closing)
            .and_then(|active| active.input.as_ref())
            .ok_or(ChatError::ChatUnavailable)?;
        input
            .try_send(line)
            .map_err(|_| ChatError::ChatUnavailable)?;
        state.selection_epoch += 1;
        Ok(())
    }

    pub(super) async fn stop(&self, id: Option<u32>) -> Result<bool, ChatError> {
        let stopped = self
            .lock()?
            .active
            .as_ref()
            .filter(|active| id.is_none_or(|key| key == active.id))
            .map(Active::stop);
        let Some(mut stopped) = stopped else {
            return Ok(false);
        };
        stopped
            .changed()
            .await
            .map_err(|_| ChatError::ChatUnavailable)?;
        Ok(*stopped.borrow())
    }

    pub(super) fn request_close(&self) -> Close {
        let Ok(mut state) = self.lock() else {
            return Close::Allow;
        };
        if state.closing {
            return Close::Waiting;
        }
        let Some(active) = &state.active else {
            return Close::Allow;
        };
        let stopped = active.stop();
        state.closing = true;
        Close::AfterTurn(stopped)
    }

    pub(super) fn close_failed(&self) {
        if let Ok(mut state) = self.lock() {
            state.closing = false;
        }
    }
}

#[cfg(test)]
mod tests;
