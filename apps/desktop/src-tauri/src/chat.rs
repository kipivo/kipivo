//! The desktop trust boundary for local chat. Only the native picker can supply a project.
mod catalog;
mod library;
mod project;
mod service;
mod session;

pub use library::Library;
pub use service::TaskAction;

use std::path::{Path, PathBuf};

use kipivo_agent::{ChatAccess, Frame, Launch};
pub use session::{ChatError, Session as Chat};
use session::{Close, TurnError};
use tauri::{CloseRequestApi, Manager, Runtime, State, Window, ipc::Channel};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::locale::{Confirmation, DialogLocale};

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
    content: Option<String>,
) -> Result<String, ChatError> {
    let store = library.inner().clone();
    background(move || store.save(&owner, &revision, content.as_deref())).await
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

#[tauri::command]
pub async fn approve_patch<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    key: String,
    patch: String,
    revision: String,
    locale: DialogLocale,
) -> Result<bool, ChatError> {
    let selection = chat.begin_selection()?;
    let (root, version) = chat.project(&key)?;
    let proposal = background(move || project::Proposal::prepare(&root, version, &patch)).await?;
    if !proposal.matches(&revision) {
        return Err(ChatError::AccessRequired);
    }
    let path = chat.project(&key)?.0.join(&proposal.path);
    if !confirm(&window, locale.patch(), &path).await {
        return Ok(false);
    }
    background(move || {
        window
            .state::<Chat>()
            .finish_review(selection, || proposal.commit())
    })
    .await?;
    Ok(true)
}

async fn confirm<R: Runtime>(window: &Window<R>, prompt: Confirmation, path: &Path) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(format!("{}\n\n{path:?}", prompt.warning))
        .title("Kipivo")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            prompt.approve,
            prompt.cancel,
        ))
        .parent(window)
        .show(move |approved| {
            let _ = tx.send(approved);
        });
    rx.await.unwrap_or(false)
}

// Only the locale and requested profile come from the WebView. The native
// prompt owns the warning, duration and actual directory being authorized.
#[tauri::command]
pub async fn request_chat_access<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    access: ChatAccess,
    locale: DialogLocale,
) -> Result<bool, ChatError> {
    chat.request_access(access, async move |folder| {
        let prompt = match access {
            ChatAccess::WorkspaceWrite => locale.workspace_write(),
            ChatAccess::FullAccess => locale.full_access(),
            ChatAccess::ReadOnly => return false,
        };
        confirm(&window, prompt, &folder).await
    })
    .await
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

// Only the fixed settings mode receives credentials, over a pipe in scratch space.
// Keep a separate response schema so saved keys can never be returned to the WebView.
#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ProviderAction {
    List,
    Save {
        id: Option<String>,
        name: String,
        model: String,
        base_url: String,
        context_window: u32,
        api_key: Option<String>,
    },
    Remove {
        id: String,
    },
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderInfo {
    id: String,
    name: String,
    model: String,
    base_url: String,
    context_window: u32,
    has_key: bool,
}

#[tauri::command]
pub async fn provider_settings<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    action: ProviderAction,
) -> Result<Vec<ProviderInfo>, TurnError> {
    profile_request(&window, &chat, &action, 16_384).await
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct DevicePreferences {
    locale: Option<DialogLocale>,
    theme: Option<String>,
    favorites: Option<Vec<String>>,
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct ModelPreference {
    model: String,
    effort: Option<String>,
    fast: bool,
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct SavedModel {
    selection: Option<ModelPreference>,
}

#[tauri::command]
pub async fn device_preferences<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    migrate: bool,
    values: DevicePreferences,
) -> Result<DevicePreferences, TurnError> {
    let mut request = serde_json::to_value(values).map_err(|_| ChatError::ChatUnavailable)?;
    request["type"] = "devicePreferences".into();
    request["migrate"] = migrate.into();
    profile_request(&window, &chat, &request, 512 * 1024).await
}

#[tauri::command]
pub async fn model_preference<R: Runtime>(
    window: Window<R>,
    chat: State<'_, Chat>,
    owner: String,
    selection: Option<ModelPreference>,
) -> Result<SavedModel, TurnError> {
    library::check_owner(&owner)?;
    let request =
        serde_json::json!({"type":"modelPreference", "owner":owner, "selection":selection});
    profile_request(&window, &chat, &request, 4096).await
}

async fn profile_request<R: Runtime, T: serde::de::DeserializeOwned>(
    window: &Window<R>,
    chat: &Chat,
    action: &impl serde::Serialize,
    limit: usize,
) -> Result<T, TurnError> {
    static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let profile = chat.profile.clone().ok_or(ChatError::ChatUnavailable)?;
    let request = serde_json::to_vec(action).map_err(|_| ChatError::ChatUnavailable)?;
    if request.len() > limit {
        return Err(ChatError::ChatUnavailable.into());
    }
    let _guard = GATE.lock().await;
    let output = kipivo_agent::profile_settings(scratch_folder(window).await?, profile, request)
        .await
        .map_err(TurnError::Agent)?;
    serde_json::from_slice(&output).map_err(|_| TurnError::Chat(ChatError::ChatUnavailable))
}

#[tauri::command]
pub async fn model_catalog<R: Runtime>(
    window: Window<R>,
    source: kipivo_agent::CatalogSource,
) -> Result<catalog::Catalog, TurnError> {
    // Discovery runs in scratch even when a project is selected.
    static PROBES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = PROBES.try_acquire().map_err(|_| ChatError::ChatBusy)?;
    let output = kipivo_agent::model_catalog(scratch_folder(&window).await?, source)
        .await
        .map_err(TurnError::Agent)?;
    catalog::project(source, output)
        .ok_or(TurnError::Agent(kipivo_agent::AgentError::ProcessFailed))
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
