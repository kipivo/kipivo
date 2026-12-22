//! Profile-scoped provider settings, native preferences and model catalog probes.
use super::{
    Chat, ChatError, TurnError, background, catalog,
    preferences::{self, DevicePreferences, ModelPreference, SavedModel},
    scratch_folder,
};
use tauri::{Runtime, Window};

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

pub(super) async fn provider_settings<R: Runtime>(
    window: &Window<R>,
    chat: &Chat,
    action: ProviderAction,
) -> Result<Vec<ProviderInfo>, TurnError> {
    profile_request(window, chat, &action, 16_384).await
}

pub(super) async fn device_preferences(
    chat: &Chat,
    migrate: bool,
    values: DevicePreferences,
) -> Result<DevicePreferences, TurnError> {
    let profile = chat.profile.clone().ok_or(ChatError::ChatUnavailable)?;
    background(move || preferences::update_device(&profile, migrate, values))
        .await
        .map_err(TurnError::Chat)
}

pub(super) async fn model_preference(
    chat: &Chat,
    owner: String,
    selection: Option<ModelPreference>,
) -> Result<SavedModel, TurnError> {
    let profile = chat.profile.clone().ok_or(ChatError::ChatUnavailable)?;
    background(move || preferences::update_model(&profile, &owner, selection))
        .await
        .map_err(TurnError::Chat)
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

pub(super) async fn model_catalog<R: Runtime>(
    window: &Window<R>,
    source: kipivo_agent::CatalogSource,
) -> Result<catalog::Catalog, TurnError> {
    // Discovery runs in scratch even when a project is selected.
    static PROBES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = PROBES.try_acquire().map_err(|_| ChatError::ChatBusy)?;
    let output = kipivo_agent::model_catalog(scratch_folder(window).await?, source)
        .await
        .map_err(TurnError::Agent)?;
    catalog::project(source, output)
        .ok_or(TurnError::Agent(kipivo_agent::AgentError::ProcessFailed))
}
