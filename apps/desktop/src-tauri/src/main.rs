#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
};

use kipivo_agent::{Event, ThreadId};
use tauri::{Manager, State, Window, WindowEvent, ipc::Channel};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::watch;

const BUSY: &str = "Stop the current reply before starting another chat.";
const UNAVAILABLE: &str = "Restart Kipivo to start a new chat.";

#[derive(Default)]
struct Conversation {
    folder: Option<PathBuf>,
    thread: Option<ThreadId>,
    stop: Option<watch::Sender<bool>>,
    closing: bool,
}

impl Conversation {
    fn idle(&self) -> Result<(), &'static str> {
        if self.stop.is_some() {
            Err(BUSY)
        } else {
            Ok(())
        }
    }

    fn reset(&mut self, folder: Option<PathBuf>) -> Result<Option<String>, &'static str> {
        self.idle()?;
        self.thread = None;
        self.folder = folder;
        Ok(self.folder.as_ref().map(|path| {
            path.file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Project".into())
        }))
    }

    fn start(&mut self) -> Result<watch::Receiver<bool>, &'static str> {
        self.idle()?;
        let (stop, cancel) = watch::channel(false);
        self.stop = Some(stop);
        Ok(cancel)
    }

    fn cancel(&self) -> bool {
        self.stop
            .as_ref()
            .is_some_and(|stop| stop.send(true).is_ok())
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
    chat.lock()?.idle()?;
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
        .ok_or("Could not open this folder.")?;
    chat.lock()?.reset(Some(path))
}

#[tauri::command]
async fn send_message(
    window: Window,
    chat: State<'_, Chat>,
    prompt: String,
    events: Channel<Event>,
) -> Result<usize, &'static str> {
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
                std::fs::create_dir_all(&scratch)
                    .map_err(|_| "Could not create a scratch folder.")?;
                scratch
            }
        };
        (folder, state.thread.clone(), state.start()?)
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
        state.stop = None;
        if let Ok(thread) = &result {
            state.thread = Some(thread.clone());
        }
        state.closing
    };
    if closing {
        let _ = window.destroy();
    }
    result.map(|_| sent)
}

#[tauri::command]
fn stop_reply(chat: State<'_, Chat>) -> Result<(), &'static str> {
    chat.lock()?.cancel();
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(Chat::default())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && let Ok(mut chat) = window.state::<Chat>().lock()
                && chat.cancel()
            {
                chat.closing = true;
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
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
    fn busy_turn_keeps_its_original_folder_until_exit() {
        let mut chat = Conversation::default();
        let folder = PathBuf::from("private/example");
        assert_eq!(chat.reset(Some(folder.clone())), Ok(Some("example".into())));
        let cancel = chat.start().unwrap();
        assert_eq!(chat.reset(None), Err(BUSY));
        assert_eq!(chat.start().unwrap_err(), BUSY);
        assert_eq!(chat.folder, Some(folder));
        assert!(chat.cancel());
        assert!(*cancel.borrow());
        assert_eq!(chat.reset(None), Err(BUSY));
        chat.stop = None;
        assert_eq!(chat.reset(None), Ok(None));
    }
}
