use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use url::Url;

use crate::keychain;

pub struct DesktopAuth {
    pub origin: Url,
    pub http: reqwest::Client,
    origin_path: PathBuf,
    pending: Mutex<Option<Pending>>,
    session_change: tokio::sync::Mutex<()>,
}

struct Pending {
    verifier: String,
    state: String,
    started: Instant,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    api_url: String,
    token: Option<String>,
    account: Option<Account>,
    can_bind_local_repository: bool,
    can_relay_terminal: bool,
    can_focus_terminal: bool,
}

#[derive(Deserialize, Serialize)]
struct Account {
    name: Option<String>,
    email: Option<String>,
}

#[derive(Deserialize)]
struct BrowserSession {
    user: Option<Account>,
}

#[derive(Deserialize)]
struct Exchange {
    session_token: String,
}

fn nonce() -> Result<String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes)
        .map_err(|_| anyhow::anyhow!("Could not generate a sign-in challenge"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl DesktopAuth {
    pub fn new(config_dir: PathBuf) -> Result<Self> {
        let origin_path = config_dir.join("control-plane-url");
        let origin = read_origin(
            &origin_path,
            option_env!("KIPIVO_DESKTOP_API_URL")
                .filter(|value| !value.is_empty())
                .unwrap_or("http://127.0.0.1:5173"),
        )?;
        Ok(Self {
            origin,
            origin_path,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            pending: Mutex::default(),
            session_change: tokio::sync::Mutex::default(),
        })
    }

    pub fn token(&self) -> Result<Option<String>> {
        keychain::read(self.origin.as_str()).context("Could not read the system keychain")
    }

    async fn load_session(&self) -> Result<Session> {
        let _guard = self.session_change.lock().await;
        self.load_session_unlocked().await
    }

    async fn load_session_unlocked(&self) -> Result<Session> {
        let mut token = self.token()?;
        let mut account = None;
        if let Some(saved) = &token {
            let response = self
                .http
                .get(self.origin.join("/api/auth/get-session")?)
                .bearer_auth(saved)
                .send()
                .await
                .context("Could not reach the control plane")?;
            let session = if response.status() == reqwest::StatusCode::UNAUTHORIZED {
                None
            } else {
                response
                    .error_for_status()?
                    .json::<Option<BrowserSession>>()
                    .await?
            };
            if let Some(session) = session {
                account = session.user;
            } else {
                keychain::clear(self.origin.as_str())
                    .context("Could not clear the system keychain")?;
                token = None;
            }
        }
        Ok(Session {
            api_url: self.origin.origin().ascii_serialization(),
            token,
            account,
            can_bind_local_repository: cfg!(unix),
            can_relay_terminal: cfg!(unix),
            can_focus_terminal: cfg!(target_os = "macos"),
        })
    }

    async fn set_origin(&self, value: &str, restart: impl FnOnce()) -> Result<()> {
        let _guard = self.session_change.lock().await;
        let origin = kipivo_runner::api_url(value.trim())?;
        ensure!(
            self.load_session_unlocked().await?.token.is_none(),
            "Sign out before changing the control plane"
        );
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("Sign-in is unavailable"))?;
        write_origin(&self.origin_path, &origin)?;
        *pending = None;
        restart();
        Ok(())
    }

    async fn begin(&self) -> Result<()> {
        let _guard = self.session_change.lock().await;
        let verifier = nonce()?;
        let state = nonce()?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut url = self.origin.join("/desktop-sign-in")?;
        url.query_pairs_mut()
            .append_pair("code_challenge", &challenge)
            .append_pair("state", &state);
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("Sign-in is unavailable"))?;
        *pending = Some(Pending {
            verifier,
            state,
            started: Instant::now(),
        });
        if open::that_detached(url.as_str()).is_err() {
            *pending = None;
            anyhow::bail!("Could not open the system browser");
        }
        Ok(())
    }

    async fn exchange(&self, url: Url) -> Result<bool> {
        let Some((code, state)) = callback_params(&url) else {
            return Ok(false);
        };
        let _guard = self.session_change.lock().await;
        let verifier = {
            let mut pending = self
                .pending
                .lock()
                .map_err(|_| anyhow::anyhow!("Sign-in is unavailable"))?;
            let Some(request) = pending.as_ref() else {
                return Ok(false);
            };
            if request.state != state {
                return Ok(false);
            }
            let request = pending.take().context("No matching sign-in request")?;
            ensure!(
                request.started.elapsed() < Duration::from_secs(600),
                "Sign-in expired. Start again in Kipivo Desktop"
            );
            request.verifier
        };
        let response = self
            .http
            .post(self.origin.join("/api/desktop/exchange")?)
            .json(&serde_json::json!({ "code": code, "code_verifier": verifier }))
            .send()
            .await
            .context("Could not reach the control plane")?;
        ensure!(
            response.status().is_success(),
            "Sign-in code expired or was already used"
        );
        let token = response.json::<Exchange>().await?.session_token;
        keychain::write(self.origin.as_str(), &token)
            .context("Could not save the session to the system keychain")?;
        Ok(true)
    }

    async fn sign_out(&self) -> Result<()> {
        let _guard = self.session_change.lock().await;
        if let Some(token) = self.token()? {
            let response = self
                .http
                .post(self.origin.join("/api/auth/sign-out")?)
                .bearer_auth(token)
                .json(&serde_json::json!({}))
                .send()
                .await
                .context("Could not reach the control plane")?;
            ensure!(
                response.status().is_success()
                    || response.status() == reqwest::StatusCode::UNAUTHORIZED,
                "Could not sign out"
            );
        }
        keychain::clear(self.origin.as_str()).context("Could not clear the system keychain")?;
        *self
            .pending
            .lock()
            .map_err(|_| anyhow::anyhow!("Sign-in is unavailable"))? = None;
        Ok(())
    }
}

fn read_origin(path: &Path, fallback: &str) -> Result<Url> {
    match fs::read_to_string(path) {
        Ok(value) => kipivo_runner::api_url(value.trim()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => kipivo_runner::api_url(fallback),
        Err(error) => Err(error).context("Could not read the saved control plane URL"),
    }
}

fn write_origin(path: &Path, origin: &Url) -> Result<()> {
    let directory = path
        .parent()
        .context("Missing desktop configuration directory")?;
    fs::create_dir_all(directory)
        .context("Could not create the desktop configuration directory")?;
    let mut temp = tempfile::NamedTempFile::new_in(directory)?;
    writeln!(temp, "{origin}")?;
    temp.as_file().sync_all()?;
    temp.persist(path)
        .map_err(|error| error.error)
        .context("Could not save the control plane URL")?;
    Ok(())
}

fn callback_params(url: &Url) -> Option<(String, String)> {
    if url.scheme() != "kipivo"
        || url.host_str() != Some("auth")
        || url.path() != "/callback"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut code = None;
    let mut state = None;
    for (key, value) in url.query_pairs() {
        let target = match key.as_ref() {
            "code" => &mut code,
            "state" => &mut state,
            _ => return None,
        };
        if target.is_some()
            || value.len() != 43
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        {
            return None;
        }
        *target = Some(value.into_owned());
    }
    Some((code?, state?))
}

#[tauri::command]
pub async fn desktop_session(auth: State<'_, DesktopAuth>) -> Result<Session, String> {
    auth.load_session().await.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn start_sign_in(auth: State<'_, DesktopAuth>) -> Result<(), String> {
    auth.begin().await.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn desktop_open_billing_url(url: String) -> Result<(), String> {
    let url = url::Url::parse(&url).map_err(|_| "Invalid billing URL")?;
    if url.scheme() != "https"
        || !matches!(
            url.host_str(),
            Some("checkout.stripe.com" | "billing.stripe.com")
        )
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Invalid billing URL".to_string());
    }
    open::that_detached(url.as_str()).map_err(|_| "Could not open billing page".to_string())
}

#[tauri::command]
pub fn desktop_open_browser_security(
    auth: State<'_, DesktopAuth>,
    workspace_id: String,
) -> Result<(), String> {
    let workspace = uuid::Uuid::parse_str(&workspace_id).map_err(|_| "Invalid workspace ID")?;
    let url = auth
        .origin
        .join(&format!("/console/workspaces/{workspace}/settings"))
        .map_err(|error| error.to_string())?;
    open::that_detached(url.as_str()).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn desktop_set_api_url(
    app: AppHandle,
    auth: State<'_, DesktopAuth>,
    api_url: String,
) -> Result<(), String> {
    auth.set_origin(&api_url, || app.request_restart())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn desktop_sign_out(auth: State<'_, DesktopAuth>) -> Result<(), String> {
    auth.sign_out().await.map_err(|error| error.to_string())
}

pub async fn complete_sign_in(app: &AppHandle, url: Url) {
    let auth = app.state::<DesktopAuth>();
    match auth.exchange(url).await {
        Ok(false) => {}
        Ok(true) => {
            crate::show(app);
            let _ = app.emit("desktop-session-changed", ());
        }
        Err(error) => {
            crate::show(app);
            let _ = app.emit("desktop-sign-in-error", error.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_origin_round_trips_over_the_default_and_can_be_replaced() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("nested/control-plane-url");
        let fallback = "http://127.0.0.1:5173";
        assert_eq!(
            read_origin(&path, fallback)?.as_str(),
            "http://127.0.0.1:5173/"
        );
        let first = kipivo_runner::api_url("https://Example.test:8443")?;
        write_origin(&path, &first)?;
        assert_eq!(read_origin(&path, fallback)?, first);
        let second = kipivo_runner::api_url("http://[::1]:1420")?;
        write_origin(&path, &second)?;
        assert_eq!(read_origin(&path, fallback)?, second);
        Ok(())
    }

    #[tokio::test]
    async fn runtime_origin_rejects_insecure_or_non_origin_urls_before_persistence() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let auth = DesktopAuth::new(directory.path().to_owned())?;
        let original = kipivo_runner::api_url("https://previous.example")?;
        write_origin(&auth.origin_path, &original)?;
        for invalid in [
            "http://remote.example",
            "https://user:pass@remote.example",
            "https://remote.example/api",
            "https://remote.example?query=1",
            "https://remote.example#fragment",
        ] {
            assert!(
                auth.set_origin(invalid, || panic!("unexpected restart"))
                    .await
                    .is_err()
            );
        }
        assert_eq!(
            read_origin(&auth.origin_path, "http://localhost")?,
            original
        );
        Ok(())
    }

    #[test]
    fn callback_accepts_only_a_valid_kipivo_auth_url() {
        let code = "A".repeat(43);
        let state = "_".repeat(43);
        let query = format!("code={code}&state={state}");
        let url = Url::parse(&format!("kipivo://auth/callback?{query}")).unwrap();
        assert_eq!(callback_params(&url), Some((code.clone(), state.clone())));
        for url in [
            format!("https://auth/callback?{query}"),
            format!("kipivo://auth.other/callback?{query}"),
            format!("kipivo://user@auth/callback?{query}"),
            format!("kipivo://auth/callback?{query}&state={state}"),
            format!("kipivo://auth/callback?{query}#invalid"),
            format!("kipivo://auth/callback?code={code}&state=short"),
        ] {
            assert_eq!(callback_params(&Url::parse(&url).unwrap()), None);
        }
    }
}
