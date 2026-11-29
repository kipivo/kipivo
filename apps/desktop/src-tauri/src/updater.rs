use anyhow::{Context, Result, ensure};
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

fn release_url(value: &str) -> Result<Url> {
    let url = Url::parse(value)?;
    ensure!(
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.host_str().is_some(),
        "Updates require HTTPS without embedded credentials"
    );
    Ok(url)
}

async fn available(app: &AppHandle) -> Result<Option<Update>> {
    let (Some(endpoint), Some(pubkey)) = (
        option_env!("KIPIVO_UPDATE_ENDPOINT"),
        option_env!("KIPIVO_UPDATE_PUBKEY"),
    ) else {
        return Ok(None);
    };
    ensure!(!pubkey.trim().is_empty(), "Missing update verification key");
    let update = app
        .updater_builder()
        .endpoints(vec![release_url(endpoint)?])?
        .pubkey(pubkey)
        .timeout(Duration::from_secs(90))
        .configure_client(|builder| builder.https_only(true))
        .build()?
        .check()
        .await?;
    if let Some(update) = &update {
        release_url(update.download_url.as_str())?;
    }
    Ok(update)
}

#[tauri::command]
pub async fn desktop_available_update(app: AppHandle) -> Result<Option<String>, String> {
    available(&app)
        .await
        .map(|update| update.map(|candidate| candidate.version))
        .map_err(|_| "Could not check for a desktop update".into())
}

#[tauri::command]
pub async fn desktop_install_update(
    app: AppHandle,
    expected_version: String,
) -> Result<(), String> {
    async fn install(app: &AppHandle, expected_version: String) -> Result<()> {
        let update = available(app).await?.context("Update unavailable")?;
        ensure!(update.version == expected_version, "Update version changed");
        update.download_and_install(|_, _| {}, || {}).await?;
        app.restart();
    }
    install(&app, expected_version)
        .await
        .map_err(|_| "Could not install the signed desktop update".into())
}

#[cfg(test)]
mod tests {
    use super::release_url;

    #[test]
    fn bundled_updater_config_initializes_without_a_release_key() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        // Tauri deserializes this block even when no release variables are set.
        let updater: tauri_plugin_updater::Config =
            serde_json::from_value(config["plugins"]["updater"].clone()).unwrap();
        assert!(updater.endpoints.is_empty());
        assert!(!updater.dangerous_insecure_transport_protocol);
    }

    #[test]
    fn updater_rejects_http_and_credentials() {
        assert!(release_url("http://localhost/latest.json").is_err());
        assert!(release_url("https://user:secret@updates.example/latest.json").is_err());
        assert!(release_url("https://updates.example/latest.json").is_ok());
    }
}
