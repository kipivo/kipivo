#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account;

use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
};

use kipivo_agent::{AgentError, Event, ThreadId};
use tauri::{
    Manager, State, Window, WindowEvent,
    ipc::{Channel, InvokeError},
};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::watch;

const BUSY: &str = "CHAT_BUSY";
const UNAVAILABLE: &str = "CHAT_UNAVAILABLE";
const FOLDER_OPEN_FAILED: &str = "FOLDER_OPEN_FAILED";
const SCRATCH_CREATE_FAILED: &str = "SCRATCH_CREATE_FAILED";

struct ActiveTurn {
    channel_id: u32,
    cancel: watch::Sender<bool>,
    stopped: watch::Sender<bool>,
}

#[derive(Default)]
struct Conversation {
    folder: Option<PathBuf>,
    thread: Option<ThreadId>,
    active: Option<ActiveTurn>,
    revision: u64,
    closing: bool,
}

impl Conversation {
    fn idle(&self) -> Result<(), &'static str> {
        if self.active.is_some() {
            Err(BUSY)
        } else {
            Ok(())
        }
    }

    fn reset(&mut self, folder: Option<PathBuf>) -> Result<Option<String>, &'static str> {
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

    fn select_folder(
        &mut self,
        revision: u64,
        path: PathBuf,
    ) -> Result<Option<String>, &'static str> {
        // A native picker can outlive the WebView that opened it.
        if self.revision != revision {
            return Err(UNAVAILABLE);
        }
        self.reset(Some(path))
    }

    fn start(&mut self, channel_id: u32) -> Result<watch::Receiver<bool>, &'static str> {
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

    fn finish(&mut self, result: &Result<ThreadId, AgentError>) {
        if let Ok(thread) = result {
            self.thread = Some(thread.clone());
        }
        if let Some(active) = self.active.take() {
            // A stop request can race with successful completion. Report the actual outcome.
            let _ = active
                .stopped
                .send(matches!(result, Err(AgentError::Stopped)));
        }
    }
}

#[derive(Default)]
struct Chat(Mutex<Conversation>);

impl Chat {
    fn lock(&self) -> Result<MutexGuard<'_, Conversation>, &'static str> {
        self.0.lock().map_err(|_| UNAVAILABLE)
    }
}

#[tauri::command]
fn new_chat(chat: State<'_, Chat>, clear_folder: bool) -> Result<Option<String>, &'static str> {
    let mut state = chat.lock()?;
    let folder = if clear_folder {
        None
    } else {
        state.folder.clone()
    };
    state.reset(folder)
}

#[tauri::command]
async fn choose_folder(
    window: Window,
    chat: State<'_, Chat>,
) -> Result<Option<String>, &'static str> {
    let revision = {
        let state = chat.lock()?;
        state.idle()?;
        state.revision
    };
    let Some(folder) = window
        .dialog()
        .file()
        .set_parent(&window)
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = folder
        .into_path()
        .ok()
        .and_then(|path| path.canonicalize().ok())
        .filter(|path| path.is_dir())
        .ok_or(FOLDER_OPEN_FAILED)?;
    chat.lock()?.select_folder(revision, path)
}

#[tauri::command]
async fn send_message(
    window: Window,
    chat: State<'_, Chat>,
    prompt: String,
    events: Channel<Event>,
) -> Result<usize, InvokeError> {
    let (folder, thread, cancel) = {
        let mut state = chat.lock()?;
        let folder = match &state.folder {
            Some(folder) => folder.clone(),
            None => {
                let scratch = window
                    .path()
                    .app_local_data_dir()
                    .map_err(|_| UNAVAILABLE)?
                    .join("scratch");
                std::fs::create_dir_all(&scratch).map_err(|_| SCRATCH_CREATE_FAILED)?;
                scratch
            }
        };
        (folder, state.thread.clone(), state.start(events.id())?)
    };

    let mut sent = 0;
    let result = kipivo_agent::send(&folder, thread.as_ref(), &prompt, cancel, |event| {
        if events.send(event).is_err() {
            return false;
        }
        sent += 1;
        true
    })
    .await;
    let closing = {
        let mut state = chat.lock()?;
        state.finish(&result);
        state.closing
    };
    if closing {
        let _ = window.destroy();
    }
    result.map(|_| sent).map_err(Into::into)
}

#[tauri::command]
async fn stop_reply(chat: State<'_, Chat>, channel_id: Option<u32>) -> Result<bool, &'static str> {
    // Only recovery after a WebView reload has no channel ID. Wait without holding the mutex
    // so the previous turn can exit before the new WebView tries to clear the session.
    let outcome = chat.lock()?.cancel(channel_id);
    let Some(mut stopped) = outcome else {
        return Ok(false);
    };
    stopped.changed().await.map_err(|_| UNAVAILABLE)?;
    Ok(*stopped.borrow())
}

fn main() {
    tauri::Builder::default()
        .manage(Chat::default())
        .setup(|app| {
            app.manage(account::Account::new(&app.config().identifier));
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && let Ok(mut chat) = window.state::<Chat>().lock()
                && chat.cancel(None).is_some()
            {
                chat.closing = true;
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            account::account_status,
            account::start_sign_in,
            account::cancel_sign_in,
            account::sign_out,
            new_chat,
            choose_folder,
            send_message,
            stop_reply
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Kipivo");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invoke_errors_reject_with_codes_only() {
        assert_eq!(InvokeError::from(BUSY).0, "CHAT_BUSY");
        assert_eq!(InvokeError::from(UNAVAILABLE).0, "CHAT_UNAVAILABLE");
        assert_eq!(
            InvokeError::from(FOLDER_OPEN_FAILED).0,
            "FOLDER_OPEN_FAILED"
        );
        assert_eq!(
            InvokeError::from(SCRATCH_CREATE_FAILED).0,
            "SCRATCH_CREATE_FAILED"
        );
        assert_eq!(
            InvokeError::from(kipivo_agent::AgentError::Stopped).0,
            "STOPPED"
        );
    }

    #[test]
    fn root_folder_label_is_language_neutral() {
        let root = std::path::MAIN_SEPARATOR_STR;
        let mut chat = Conversation::default();
        assert_eq!(chat.reset(Some(root.into())), Ok(Some(root.into())));
    }

    #[test]
    fn busy_turn_keeps_its_original_folder_until_exit() {
        let mut chat = Conversation::default();
        let folder = PathBuf::from("private/example");
        assert_eq!(chat.reset(Some(folder.clone())), Ok(Some("example".into())));
        let cancel = chat.start(1).unwrap();
        assert_eq!(chat.reset(None), Err(BUSY));
        assert_eq!(chat.start(2).unwrap_err(), BUSY);
        assert_eq!(chat.folder, Some(folder));
        let stopped = chat.cancel(None).unwrap();
        assert!(*cancel.borrow());
        assert_eq!(chat.reset(None), Err(BUSY));
        chat.finish(&Err(AgentError::Stopped));
        assert!(*stopped.borrow());
        assert_eq!(chat.reset(None), Ok(None));
    }

    #[test]
    fn a_late_stop_cannot_cancel_the_next_channel() {
        let mut chat = Conversation::default();
        let first = chat.start(1).unwrap();
        let pending = chat.cancel(Some(1)).unwrap();
        assert!(*first.borrow());
        chat.finish(&Err(AgentError::CodexFailed));
        assert!(!*pending.borrow());
        assert!(chat.cancel(Some(1)).is_none());

        let second = chat.start(2).unwrap();
        assert!(chat.cancel(Some(1)).is_none());
        assert!(!*second.borrow());
    }

    #[test]
    fn a_delayed_picker_cannot_restore_a_folder_after_reset() {
        let mut chat = Conversation::default();
        chat.reset(Some("previous".into())).unwrap();
        let revision = chat.revision;
        chat.reset(None).unwrap();
        assert_eq!(chat.select_folder(revision, "old".into()), Err(UNAVAILABLE));
        assert_eq!(chat.folder, None);
        assert_eq!(
            chat.select_folder(chat.revision, "current".into()),
            Ok(Some("current".into()))
        );
    }
}
