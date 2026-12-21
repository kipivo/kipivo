//! The desktop trust boundary for local chat. Only the native picker can supply a project.
mod catalog;
mod session;

use std::path::PathBuf;

use kipivo_agent::{ChatAccess, Frame, Launch};
pub use session::{ChatError, Session as Chat};
use session::{Close, TurnError};
use tauri::{CloseRequestApi, Manager, Runtime, State, Window, ipc::Channel};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[tauri::command]
pub fn new_chat(chat: State<'_, Chat>, clear_folder: bool) -> Result<Option<String>, ChatError> {
    chat.reset(clear_folder)
}

#[derive(serde::Deserialize, serde::Serialize, specta::Type)]
pub enum DialogLocale {
    #[serde(rename = "en")]
    English,
    #[serde(rename = "zh-CN")]
    Chinese,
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
        let (warning, allow, cancel) = match (access, locale) {
            (ChatAccess::WorkspaceWrite, DialogLocale::Chinese) => (
                "允许本次对话中的智能体修改项目文件？支持命令的智能体还可在项目内运行命令。请只授权你信任的项目。",
                "允许工作区读写", "取消",
            ),
            (ChatAccess::FullAccess, DialogLocale::Chinese) => (
                "允许本次对话中的智能体使用完全访问？命令将不受沙箱限制，可能读写项目之外的文件、访问网络或删除数据。你可以随时切回只读。下方是起始目录。",
                "本次对话允许完全访问", "取消",
            ),
            (ChatAccess::WorkspaceWrite, DialogLocale::English) => (
                "Allow agents to edit this project for this chat? Agents with command tools can also run commands in the project. Only allow projects you trust.",
                "Allow workspace writes", "Cancel",
            ),
            (ChatAccess::FullAccess, DialogLocale::English) => (
                "Allow agents full access for the rest of this chat? Commands run outside the sandbox and can access the network, change files outside the project or delete data. You can switch back to read-only. Starting directory shown below.",
                "Allow for this chat", "Cancel",
            ),
            (ChatAccess::ReadOnly, _) => return false,
        };
        let (tx, rx) = tokio::sync::oneshot::channel();
        window.dialog()
            .message(format!("{warning}\n\n{folder:?}"))
            .title("Kipivo")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(allow.into(), cancel.into()))
            .parent(&window)
            .show(move |approved| { let _ = tx.send(approved); });
        rx.await.unwrap_or(false)
    }).await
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
    static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let profile = chat.profile.clone().ok_or(ChatError::ChatUnavailable)?;
    let request = serde_json::to_vec(&action).map_err(|_| ChatError::ChatUnavailable)?;
    if request.len() > 16384 {
        return Err(ChatError::ChatUnavailable.into());
    }
    let _guard = GATE.lock().await;
    let output = kipivo_agent::provider_settings(scratch_folder(&window).await?, profile, request)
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
