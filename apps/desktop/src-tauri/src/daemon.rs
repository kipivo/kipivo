use anyhow::{Context, Result, ensure};
use kipivo_runner::{Credentials, Home};
use serde::Deserialize;
use std::{
    process::{Command, Stdio},
    time::Duration,
};
use tauri::State;

use crate::auth::DesktopAuth;

#[derive(Default)]
pub struct Provision(tokio::sync::Mutex<()>);

#[derive(Deserialize)]
struct Rpc<T> {
    json: T,
}

#[derive(Deserialize)]
struct Workspace {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Registration {
    runner_id: String,
    runner_token: String,
}

fn initialize_runner_tls() {
    // Tauri plugins also enable ring. The Runner uses the same provider as reqwest 0.13.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

pub fn run() -> Result<()> {
    initialize_runner_tls();
    let executor = if cfg!(debug_assertions) {
        std::env::var("KIPIVO_EXECUTOR").ok()
    } else {
        None
    };
    tokio::runtime::Runtime::new()?.block_on(kipivo_runner::run_daemon(Home::discover()?, executor))
}

async fn enroll(auth: &DesktopAuth, home: &Home) -> Result<()> {
    let token = auth
        .token()?
        .context("Sign in before registering this runner")?;
    let result = auth
        .http
        .post(auth.origin.join("/rpc/workspaces/list")?)
        .bearer_auth(&token)
        .json(&serde_json::json!({ "json": {} }))
        .send()
        .await?
        .error_for_status()?
        .json::<Rpc<Vec<Workspace>>>()
        .await?;
    let workspace = result
        .json
        .first()
        .context("No workspace available for this runner")?;
    let registered = auth.http.post(auth.origin.join("/rpc/runners/register")?).bearer_auth(&token)
        .json(&serde_json::json!({ "json": { "workspaceId": workspace.id, "name": "Kipivo Desktop" } }))
        .send().await?.error_for_status()?.json::<Rpc<Registration>>().await?.json;
    let credentials = Credentials {
        api_url: auth.origin.to_string(),
        runner_token: registered.runner_token,
    };
    let stored = home.save_credentials_if_absent(&credentials);
    if !matches!(stored, Ok(true)) {
        let revoke = auth
            .http
            .post(auth.origin.join("/rpc/runners/revoke")?)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "json": { "runnerId": registered.runner_id } }))
            .send()
            .await;
        if !revoke.is_ok_and(|response| response.status().is_success()) {
            eprintln!("Could not revoke an unused runner registration");
        }
    }
    stored?;
    Ok(())
}

async fn ensure_running(auth: &DesktopAuth) -> Result<String> {
    let home = Home::discover()?;
    if home.credentials()?.is_none() && !home.daemon_running()? {
        enroll(auth, &home)
            .await
            .context("Could not enroll the local runner")?;
    }
    let credentials = home.credentials()?.context("No local runner credentials")?;
    ensure!(
        kipivo_runner::api_url(&credentials.api_url)? == auth.origin,
        "Local runner credentials belong to another control plane"
    );
    if home.daemon_running()? {
        return Ok("Local runner reused".into());
    }
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--kipivo-daemon")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("Could not start the local runner")?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    for _ in 0..40 {
        if home.daemon_running()? {
            return Ok("Local runner started".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("The local runner did not start")
}

#[tauri::command]
pub async fn ensure_runner(
    auth: State<'_, DesktopAuth>,
    provision: State<'_, Provision>,
) -> Result<String, String> {
    let _guard = provision.0.lock().await;
    ensure_running(&auth)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn hosted_runner_initializes_rustls_with_both_tls_providers_enabled() {
        super::initialize_runner_tls();
        // The WebSocket transport asks rustls for the process default through this builder.
        let _ = rustls::ClientConfig::builder();
    }
}
