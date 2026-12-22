//! Native confirmation dialogs, folder selection and patch review approval.
use super::{Chat, ChatError, background, project};
use crate::locale::{Confirmation, DialogLocale};
use kipivo_agent::ChatAccess;
use std::path::Path;
use tauri::{Manager, Runtime, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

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

pub(super) async fn approve_patch<R: Runtime>(
    window: &Window<R>,
    chat: &Chat,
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
    if !confirm(window, locale.patch(), &path).await {
        return Ok(false);
    }
    let window = window.clone();
    background(move || {
        window
            .state::<Chat>()
            .finish_review(selection, || proposal.commit())
    })
    .await?;
    Ok(true)
}

// Only the locale and requested profile come from the WebView. The native
// prompt owns the warning, duration and actual directory being authorized.
pub(super) async fn request_chat_access<R: Runtime>(
    window: &Window<R>,
    chat: &Chat,
    access: ChatAccess,
    locale: DialogLocale,
) -> Result<bool, ChatError> {
    chat.request_access(access, async move |folder| {
        let prompt = match access {
            ChatAccess::WorkspaceWrite => locale.workspace_write(),
            ChatAccess::FullAccess => locale.full_access(),
            ChatAccess::ReadOnly => return false,
        };
        confirm(window, prompt, &folder).await
    })
    .await
}

pub(super) async fn choose_folder<R: Runtime>(
    window: &Window<R>,
    chat: &Chat,
) -> Result<Option<String>, ChatError> {
    let selection = chat.begin_selection()?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(window)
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
