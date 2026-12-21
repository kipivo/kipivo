//! In-memory conversation state and turn coordination. No window or process APIs.
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
};

use kipivo_agent::{AgentError, Event, Provider, Request};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ChatError {
    ChatBusy,
    ChatUnavailable,
    FolderOpenFailed,
    ScratchCreateFailed,
}

struct ActiveTurn {
    channel_id: u32,
    cancel: watch::Sender<bool>,
    stopped: watch::Sender<bool>,
}

struct Conversation<T> {
    folder: Option<PathBuf>,
    thread: Option<T>,
    active: Option<ActiveTurn>,
    revision: u64,
    closing: bool,
}

impl<T> Default for Conversation<T> {
    fn default() -> Self {
        Self {
            folder: None,
            thread: None,
            active: None,
            revision: 0,
            closing: false,
        }
    }
}

impl<T> Conversation<T> {
    fn idle(&self) -> Result<(), ChatError> {
        if self.active.is_some() || self.closing {
            Err(ChatError::ChatBusy)
        } else {
            Ok(())
        }
    }

    fn reset(&mut self, folder: Option<PathBuf>) -> Result<Option<String>, ChatError> {
        self.idle()?;
        self.revision += 1;
        self.thread = None;
        self.folder = folder;
        Ok(self.folder.as_ref().map(|path| {
            path.file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_else(|| std::path::MAIN_SEPARATOR_STR.into())
        }))
    }

    fn select_folder(&mut self, revision: u64, path: PathBuf) -> Result<Option<String>, ChatError> {
        // A native picker can outlive the WebView that opened it.
        if self.revision != revision {
            return Err(ChatError::ChatUnavailable);
        }
        self.reset(Some(path))
    }

    fn start(&mut self, channel_id: u32) -> Result<watch::Receiver<bool>, ChatError> {
        self.idle()?;
        self.revision += 1;
        let (cancel, receiver) = watch::channel(false);
        let (stopped, _) = watch::channel(false);
        self.active = Some(ActiveTurn {
            channel_id,
            cancel,
            stopped,
        });
        Ok(receiver)
    }

    fn cancel(&self, channel_id: Option<u32>) -> Option<watch::Receiver<bool>> {
        let active = self.active.as_ref()?;
        if channel_id.is_some_and(|id| id != active.channel_id) {
            return None;
        }
        let stopped = active.stopped.subscribe();
        let _ = active.cancel.send(true);
        Some(stopped)
    }

    fn finish(&mut self, result: Result<T, AgentError>) {
        let stopped = matches!(result, Err(AgentError::Stopped));
        if let Ok(thread) = result {
            self.thread = Some(thread);
        }
        if let Some(active) = self.active.take() {
            // A stop request can race with successful completion. Report the actual outcome.
            let _ = active.stopped.send(stopped);
        }
    }
}

// The native callback keeps the picker reserved even if the WebView goes away.
// A separate revision check prevents an old selection from undoing a reset.
pub(super) struct Selection {
    revision: u64,
    _permit: tokio::sync::OwnedMutexGuard<()>,
}

pub struct Session<P: Provider> {
    picker: Arc<tokio::sync::Mutex<()>>,
    provider: P,
    state: Mutex<Conversation<P::Thread>>,
}

pub(super) struct Turn<'a> {
    pub channel_id: u32,
    pub prompt: &'a str,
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

pub(super) enum Close {
    Allow,
    Waiting,
    AfterTurn(watch::Receiver<bool>),
}

// Own the single active slot until the provider future has been dropped. An aborted
// task or a panic must release the slot and wake both stop and close waiters.
struct TurnGuard<'a, T> {
    state: &'a Mutex<Conversation<T>>,
    outcome: Result<T, AgentError>,
}

impl<T> Drop for TurnGuard<'_, T> {
    fn drop(&mut self) {
        let result = std::mem::replace(&mut self.outcome, Err(AgentError::Stopped));
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.finish(result);
    }
}

impl<P: Provider> Session<P> {
    pub fn new(provider: P) -> Self {
        Self {
            provider,
            state: Mutex::default(),
            picker: Default::default(),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, Conversation<P::Thread>>, ChatError> {
        self.state.lock().map_err(|_| ChatError::ChatUnavailable)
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

    #[cfg(test)]
    pub(super) fn start_test_turn(
        &self,
        channel_id: u32,
    ) -> (watch::Receiver<bool>, watch::Sender<bool>) {
        let mut state = self.lock().unwrap();
        let cancel = state.start(channel_id).unwrap();
        (cancel, state.active.as_ref().unwrap().stopped.clone())
    }

    pub(super) fn begin_selection(&self) -> Result<Selection, ChatError> {
        let state = self.lock()?;
        state.idle()?;
        let permit = self
            .picker
            .clone()
            .try_lock_owned()
            .map_err(|_| ChatError::ChatBusy)?;
        Ok(Selection {
            revision: state.revision,
            _permit: permit,
        })
    }

    pub(super) fn select_folder(
        &self,
        selection: Selection,
        path: PathBuf,
    ) -> Result<Option<String>, ChatError> {
        self.lock()?.select_folder(selection.revision, path)
    }

    pub(super) async fn send<F>(
        &self,
        turn: Turn<'_>,
        scratch: impl FnOnce() -> F,
        mut deliver: impl FnMut(Event) -> bool + Send,
    ) -> Result<usize, TurnError>
    where
        F: Future<Output = Result<PathBuf, ChatError>> + Send,
    {
        let (folder, thread, mut cancel) = {
            let mut state = self.lock()?;
            (
                state.folder.clone(),
                state.thread.clone(),
                state.start(turn.channel_id)?,
            )
        };

        let mut guard = TurnGuard {
            state: &self.state,
            outcome: Err(AgentError::Stopped),
        };
        // Neither filesystem work nor the provider may block stop or close on the lock.
        let folder = match folder {
            Some(path) => path,
            None => tokio::select! {
                biased;
                _ = cancel.changed() => return Err(TurnError::Agent(AgentError::Stopped)),
                result = scratch() => result?,
            },
        };
        let mut sent = 0;
        let request = Request {
            directory: &folder,
            thread: thread.as_ref(),
            prompt: turn.prompt,
        };
        guard.outcome = self
            .provider
            .send(request, cancel, |event| {
                if !deliver(event) {
                    return false;
                }
                sent += 1;
                true
            })
            .await;
        guard
            .outcome
            .as_ref()
            .map(|_| sent)
            .map_err(|error| TurnError::Agent(*error))
    }

    pub(super) async fn stop(&self, channel_id: Option<u32>) -> Result<bool, ChatError> {
        // Only reload recovery has no channel. Release the lock before waiting for finish.
        let outcome = self.lock()?.cancel(channel_id);
        let Some(mut stopped) = outcome else {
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
        let Some(stopped) = state.cancel(None) else {
            return Close::Allow;
        };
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
