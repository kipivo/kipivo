//! The desktop trust boundary for local chat. Only the native picker can supply a project.
mod catalog;
mod dialog;
mod library;
mod preferences;
mod profile;
mod project;
mod service;
mod session;

pub use library::Library;
pub use service::TaskAction;
pub use session::{ChatError, Session as Chat};

use std::path::PathBuf;

use crate::locale::DialogLocale;
use kipivo_agent::{ChatAccess, Frame, Launch};
use preferences::{DevicePreferences, ModelPreference, SavedModel};
use profile::{ProviderAction, ProviderInfo};
use session::{Close, TurnError};
use tauri::{CloseRequestApi, Manager, Runtime, State, Window, ipc::Channel};

#[tauri::command]
pub async fn new_chat(
    chat: State<'_, Chat>,
    clear_folder: bool,
    workspace: Option<String>,
) -> Result<Option<String>, ChatError> {
    if let Some(owner) = workspace {
        if !clear_folder {
            return Err(ChatError::ChatUnavailable);
        }
        chat.switch_workspace(owner).await?;
        return Ok(None);
    }
    chat.reset(clear_folder)
}

#[tauri::command]
pub fn selected_project(chat: State<'_, Chat>) -> Result<Option<String>, ChatError> {
    Ok(chat.selected_folder()?.as_deref().map(session::project_key))
}

#[tauri::command]
pub async fn reopen_project(
    chat: State<'_, Chat>,
    key: String,
) -> Result<Option<String>, ChatError> {
    let selection = chat.begin_selection()?;
    let path = chat.recalled(&key)?;
    if !path.is_dir() || path.canonicalize().ok().as_ref() != Some(&path) {
        return Err(ChatError::FolderOpenFailed);
    }
    chat.select_folder(selection, path).await
}

async fn background<T: Send + 'static>(
    op: impl FnOnce() -> Result<T, ChatError> + Send + 'static,
) -> Result<T, ChatError> {
    tauri::async_runtime::spawn_blocking(op)
        .await
        .map_err(|_| ChatError::ChatUnavailable)?
}

#[tauri::command]
pub async fn background_tasks(
    chat: State<'_, Chat>,
    owner: String,
    action: TaskAction,
) -> Result<String, TurnError> {
    service::request(&chat, owner, action).await
}

#[tauri::command]
pub async fn load_library(
    library: State<'_, Library>,
    owner: String,
) -> Result<library::Stored, ChatError> {
    let store = library.inner().clone();
    background(move || store.load(&owner)).await
}

#[tauri::command]
pub async fn save_library(
    library: State<'_, Library>,
    owner: String,
    revision: String,
    change: Option<library::LibraryChange>,
) -> Result<String, ChatError> {
    let store = library.inner().clone();
    background(move || store.save(&owner, &revision, change.as_ref())).await
}

#[tauri::command]
pub async fn inspect_project(
    chat: State<'_, Chat>,
    key: String,
    action: project::Inspect,
) -> Result<project::Inspection, ChatError> {
    static GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = GATE.try_acquire().map_err(|_| ChatError::ChatBusy)?;
    let (root, revision) = chat.project(&key)?;
    let result = background(move || project::inspect(&root, revision, action)).await?;
    if chat.project(&key)?.1 != revision {
        return Err(ChatError::AccessRequired);
    }
    Ok(result)
}

async fn scratch_folder<R: Runtime>(window: &Window<R>) -> Result<PathBuf, ChatError> {
    let scratch = window
        .path()
        .app_local_data_dir()
        .map_err(|_| ChatError::ChatUnavailable)?
        .join(format!("scratch-{}", window.state::<Chat>().workspace()?));
    tauri::async_runtime::spawn_blocking(move || {
        if scratch.is_symlink() {
            return Err(ChatError::ScratchCreateFailed);
        }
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
pub async fn approve_patch<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    key: String,
    patch: String,
    revision: String,
    locale: DialogLocale,
) -> Result<bool, ChatError> {
    dialog::approve_patch(&window, &chat, key, patch, revision, locale).await
}

#[tauri::command]
pub async fn request_chat_access<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    access: ChatAccess,
    locale: DialogLocale,
) -> Result<bool, ChatError> {
    dialog::request_chat_access(&window, &chat, access, locale).await
}

#[tauri::command]
pub async fn choose_folder<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
) -> Result<Option<String>, ChatError> {
    dialog::choose_folder(&window, &chat).await
}

#[tauri::command]
pub async fn provider_settings<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    action: ProviderAction,
) -> Result<Vec<ProviderInfo>, TurnError> {
    profile::provider_settings(&window, &chat, action).await
}

#[tauri::command]
pub async fn device_preferences<R: Runtime>(
    _window: Window<R>,
    chat: State<'_, Chat>,
    migrate: bool,
    values: DevicePreferences,
) -> Result<DevicePreferences, TurnError> {
    profile::device_preferences(&chat, migrate, values).await
}

#[tauri::command]
pub async fn model_preference<R: Runtime>(
    _window: Window<R>,
    chat: State<'_, Chat>,
    owner: String,
    selection: Option<ModelPreference>,
) -> Result<SavedModel, TurnError> {
    profile::model_preference(&chat, owner, selection).await
}

#[tauri::command]
pub async fn model_catalog<R: Runtime>(
    window: Window<R>,
    source: kipivo_agent::CatalogSource,
) -> Result<catalog::Catalog, TurnError> {
    profile::model_catalog(&window, source).await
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
