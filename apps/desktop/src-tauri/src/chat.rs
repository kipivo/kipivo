//! The desktop trust boundary for local chat. Only the native picker can supply a project.
mod session;

use std::path::PathBuf;

use kipivo_agent::{Frame, Launch};
pub use session::{ChatError, Session as Chat};
use session::{Close, TurnError};
use tauri::{CloseRequestApi, Manager, Runtime, State, Window, ipc::Channel};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub fn new_chat(chat: State<'_, Chat>, clear_folder: bool) -> Result<Option<String>, ChatError> {
    chat.reset(clear_folder)
}

#[tauri::command]
pub async fn choose_folder<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
) -> Result<Option<String>, ChatError> {
    let selection = chat.begin_selection()?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .pick_folder(move |folder| {
            let _ = tx.send((selection, folder));
        });
    let (selection, folder) = rx.await.map_err(|_| ChatError::FolderOpenFailed)?;
    let Some(folder) = folder else {
        return Ok(None);
    };
    let path = tauri::async_runtime::spawn_blocking(move || {
        folder
            .into_path()
            .ok()
            .and_then(|path| path.canonicalize().ok())
            .filter(|path| path.is_dir())
    })
    .await
    .map_err(|_| ChatError::FolderOpenFailed)?
    .ok_or(ChatError::FolderOpenFailed)?;
    chat.select_folder(selection, path).await
}

async fn scratch_folder<R: Runtime>(window: &Window<R>) -> Result<PathBuf, ChatError> {
    let scratch = window
        .path()
        .app_local_data_dir()
        .map_err(|_| ChatError::ChatUnavailable)?
        .join("scratch");
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&scratch).map_err(|_| ChatError::ScratchCreateFailed)?;
        Ok(scratch)
    })
    .await
    .map_err(|_| ChatError::ScratchCreateFailed)?
}

pub(crate) async fn workspace<R: Runtime>(window: &Window<R>) -> Result<PathBuf, ChatError> {
    match window.state::<Chat>().selected_folder()? {
        Some(folder) => Ok(folder),
        None => scratch_folder(window).await,
    }
}

#[tauri::command]
pub async fn start_agent<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    launch: Launch,
    events: Channel<Frame>,
) -> Result<u32, TurnError> {
    chat.run(
        events.id(),
        launch,
        async || scratch_folder(&window).await,
        |frame| events.send(frame).is_ok(),
    )
    .await
}

#[tauri::command]
pub fn write_agent(chat: State<'_, Chat>, channel_id: u32, line: String) -> Result<(), ChatError> {
    chat.write(channel_id, line)
}

// The send task itself may be cancelled, so the window owns its close waiter.
pub fn close<R: Runtime>(window: &Window<R>, api: &CloseRequestApi) {
    match window.state::<Chat>().request_close() {
        Close::Allow => {}
        Close::Waiting => api.prevent_close(),
        Close::AfterTurn(mut stopped) => {
            api.prevent_close();
            let window = window.clone();
            tauri::async_runtime::spawn(async move {
                let _ = stopped.changed().await;
                if window.destroy().is_err() {
                    window.state::<Chat>().close_failed();
                }
            });
        }
    }
}

#[tauri::command]
pub async fn stop_reply(chat: State<'_, Chat>, channel_id: Option<u32>) -> Result<bool, ChatError> {
    chat.stop(channel_id).await
}

#[cfg(test)]
mod tests;
