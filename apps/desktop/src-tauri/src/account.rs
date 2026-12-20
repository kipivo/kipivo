use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

#[cfg(target_os = "macos")]
use apple_native_keyring_store::keychain::Store;
use keyring_core::{Entry, Error, api::CredentialStoreApi};
use reqwest::{Client, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;
use tokio::sync::{Mutex, watch};
#[cfg(windows)]
use windows_native_keyring_store::Store;
#[cfg(all(unix, not(target_os = "macos")))]
use zbus_secret_service_keyring_store::Store;

const CLIENT: &str = "kipivo-desktop";
const CONFIG: &str = "ACCOUNT_CONFIG";
const NETWORK: &str = "ACCOUNT_UNAVAILABLE";
const STORAGE: &str = "ACCOUNT_STORAGE";
const EXPIRED: &str = "ACCOUNT_EXPIRED";
const LIMITED: &str = "ACCOUNT_LIMITED";
type Result<T> = std::result::Result<T, &'static str>;

fn web_origin(value: Option<&str>, dev: bool) -> Result<String> {
    let value = value
        .filter(|value| !value.is_empty())
        .or(dev.then_some("http://127.0.0.1:3100"))
        .ok_or(CONFIG)?;
    let url = Url::parse(value).map_err(|_| CONFIG)?;
    let origin = url.origin().ascii_serialization();
    let local = dev
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if (url.scheme() != "https" && !local) || (value != origin && value != format!("{origin}/")) {
        return Err(CONFIG);
    }
    Ok(origin)
}

struct Site {
    origin: String,
    identifier: String,
    http: Client,
    entry: fn(&str, &str) -> keyring_core::Result<Entry>,
}

impl Site {
    fn new(identifier: &str) -> Result<Self> {
        let origin = web_origin(option_env!("KIPIVO_WEB_URL"), identifier.ends_with(".dev"))?;
        let http = Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(Policy::none())
            .build()
            .map_err(|_| NETWORK)?;
        Ok(Self {
            origin,
            identifier: identifier.into(),
            http,
            // Secret Service may start after the desktop app. Reconnect on each attempt.
            entry: |service, origin| Store::new()?.build(service, origin, None),
        })
    }

    // Keychain calls can block on the OS unlock dialog. Scope entries to this build and site.
    async fn credential<T: Send + 'static>(
        &self,
        action: impl FnOnce(Entry) -> keyring_core::Result<T> + Send + 'static,
    ) -> Result<T> {
        let service = self.identifier.clone();
        let origin = self.origin.clone();
        let entry = self.entry;
        tauri::async_runtime::spawn_blocking(move || action(entry(&service, &origin)?))
            .await
            .map_err(|_| STORAGE)?
            .map_err(|_| STORAGE)
    }

    async fn read(&self) -> Result<Option<String>> {
        self.credential(|entry| match entry.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(Error::NoEntry) => Ok(None),
            Err(error) => Err(error),
        })
        .await
    }

    async fn clear(&self) -> Result<()> {
        self.credential(|entry| match entry.delete_credential() {
            Err(Error::NoEntry) => Ok(()),
            result => result,
        })
        .await
    }

    fn post(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .post(format!("{}/api/auth/{path}", self.origin))
            .header("Origin", &self.origin)
    }

    async fn viewer(&self, token: &str, temporary: bool) -> AccountStatus {
        #[derive(Deserialize)]
        struct Session {
            user: Viewer,
        }
        // Only an authoritative null session invalidates a saved credential.
        let Ok(response) = self
            .http
            .get(format!("{}/api/auth/get-session", self.origin))
            .bearer_auth(token)
            .send()
            .await
        else {
            return AccountStatus::Offline;
        };
        if response.status() != StatusCode::OK {
            return AccountStatus::Offline;
        }
        match response.json::<Option<Session>>().await {
            Err(_) => AccountStatus::Offline,
            Ok(Some(session)) => AccountStatus::SignedIn {
                user: session.user,
                temporary,
            },
            Ok(None) => AccountStatus::SignedOut,
        }
    }

    async fn revoke(&self, token: &str) -> Result<()> {
        let response = self
            .post("sign-out")
            .bearer_auth(token)
            .json(&json!({}))
            .send()
            .await
            .map_err(|_| NETWORK)?;
        #[derive(Deserialize)]
        struct SignedOut {
            success: bool,
        }
        if !response.status().is_success()
            || !response
                .json::<SignedOut>()
                .await
                .is_ok_and(|value| value.success)
        {
            return Err(NETWORK);
        }
        Ok(())
    }
}

#[derive(Deserialize, Serialize)]
pub struct Viewer {
    name: String,
    email: String,
}

#[derive(Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AccountStatus {
    SignedOut,
    Offline,
    Pending {
        code: String,
        url: String,
        retry_ms: u64,
        retrying: bool,
    },
    SignedIn {
        user: Viewer,
        temporary: bool,
    },
}

#[derive(Deserialize)]
struct Codes {
    device_code: String,
    user_code: String,
    expires_in: u64,
    interval: u64,
}

struct Pending {
    device_code: String,
    code: String,
    expires: Instant,
    interval: Duration,
    // None reserves the only in-flight exchange for this code.
    next: Option<Instant>,
    backoff: Duration,
}

impl Pending {
    fn new(codes: Codes, now: Instant) -> Result<Self> {
        if codes.user_code.len() != 8
            || !codes
                .user_code
                .bytes()
                .all(|c| b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(&c))
            || codes.device_code.is_empty()
            || !(1..=600).contains(&codes.expires_in)
            || !(1..=codes.expires_in).contains(&codes.interval)
        {
            return Err(NETWORK);
        }
        let interval = Duration::from_secs(codes.interval);
        Ok(Self {
            device_code: codes.device_code,
            code: codes.user_code,
            expires: now + Duration::from_secs(codes.expires_in),
            interval,
            next: Some(now + interval),
            backoff: Duration::ZERO,
        })
    }

    fn status(&self, origin: &str) -> AccountStatus {
        let now = Instant::now();
        AccountStatus::Pending {
            code: self.code.clone(),
            url: format!("{origin}/device"),
            retrying: !self.backoff.is_zero(),
            retry_ms: self
                .next
                .unwrap_or(now + self.interval)
                .min(self.expires)
                .saturating_duration_since(now)
                .as_millis() as u64
                + 1,
        }
    }

    fn schedule(&mut self, now: Instant, retry_after: Option<Duration>) {
        self.backoff = match retry_after {
            Some(_) => (self.backoff.max(self.interval) * 2).min(Duration::from_secs(60)),
            None => Duration::ZERO,
        };
        let delay = self
            .interval
            .max(self.backoff)
            .max(retry_after.unwrap_or_default());
        self.next = Some(now + delay.min(self.expires.saturating_duration_since(now)));
    }
}

enum Poll {
    Pending,
    SlowDown,
    Retry(Duration),
    Authorized {
        token: String,
        status: AccountStatus,
    },
}

impl Site {
    async fn issue(&self) -> Result<Pending> {
        let response = self
            .post("device/code")
            .json(&json!({ "client_id": CLIENT }))
            .send()
            .await
            .map_err(|_| NETWORK)?;
        match response.status() {
            StatusCode::OK => (),
            StatusCode::TOO_MANY_REQUESTS => return Err(LIMITED),
            _ => return Err(NETWORK),
        }
        let codes = response.json().await.map_err(|_| NETWORK)?;
        Pending::new(codes, Instant::now())
    }

    async fn exchange(&self, device_code: &str) -> Result<Poll> {
        #[derive(Deserialize)]
        struct Token {
            access_token: String,
        }
        #[derive(Deserialize)]
        struct Failure {
            error: String,
        }

        let Ok(response) = self
            .post("device/token")
            .json(&json!({
                "client_id": CLIENT,
                "device_code": device_code,
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            }))
            .send()
            .await
        else {
            return Ok(Poll::Retry(Duration::ZERO));
        };
        match response.status() {
            StatusCode::OK => {
                let Ok(Token {
                    access_token: token,
                }) = response.json::<Token>().await
                else {
                    return Ok(Poll::Retry(Duration::ZERO));
                };
                if token.is_empty() {
                    return Err(NETWORK);
                }
                let status = self.viewer(&token, false).await;
                Ok(Poll::Authorized { token, status })
            }
            StatusCode::BAD_REQUEST => {
                let Ok(failure) = response.json::<Failure>().await else {
                    return Ok(Poll::Retry(Duration::ZERO));
                };
                match failure.error.as_str() {
                    "authorization_pending" => Ok(Poll::Pending),
                    "slow_down" => Ok(Poll::SlowDown),
                    "expired_token" | "invalid_grant" => Err(EXPIRED),
                    "access_denied" => Err("ACCOUNT_DENIED"),
                    _ => Err(NETWORK),
                }
            }
            status
                if status.is_server_error()
                    || matches!(
                        status,
                        StatusCode::TOO_MANY_REQUESTS | StatusCode::REQUEST_TIMEOUT
                    ) =>
            {
                // Better Auth uses X-Retry-After. A reverse proxy may send Retry-After.
                let seconds = ["retry-after", "x-retry-after"]
                    .iter()
                    .filter_map(|name| response.headers().get(*name)?.to_str().ok()?.parse().ok())
                    .max()
                    .unwrap_or(0);
                Ok(Poll::Retry(Duration::from_secs(seconds)))
            }
            _ => Err(NETWORK),
        }
    }
}

#[derive(Default)]
enum Login {
    #[default]
    Idle,
    Waiting {
        request: Pending,
        persist: bool,
    },
    Temporary(String),
}

impl Login {
    async fn restore(&mut self, site: &Site) -> Result<AccountStatus> {
        if let Self::Temporary(token) = self {
            let status = site.viewer(token, true).await;
            if matches!(status, AccountStatus::SignedOut) {
                *self = Self::Idle;
            }
            return Ok(status);
        }
        let Some(token) = site.read().await? else {
            return Ok(AccountStatus::SignedOut);
        };
        let status = site.viewer(&token, false).await;
        if matches!(status, AccountStatus::SignedOut) {
            site.clear().await?;
        }
        Ok(status)
    }
}

pub struct Account {
    site: Result<Site>,
    // Serialize credential changes, but let cancellation proceed during the exchange.
    login: Mutex<Login>,
    cancel: watch::Sender<u64>,
    aborted: AtomicU64,
}

impl Account {
    pub fn new(identifier: &str) -> Self {
        Self {
            site: Site::new(identifier),
            login: Mutex::new(Login::Idle),
            cancel: watch::channel(0).0,
            aborted: AtomicU64::new(0),
        }
    }

    fn site(&self) -> Result<&Site> {
        self.site.as_ref().map_err(|error| *error)
    }

    async fn cancel_sign_in(&self) -> Result<AccountStatus> {
        // Cancelling a code request must never delete a previously saved credential.
        let mut id = 0;
        self.cancel.send_modify(|n| {
            *n += 1;
            id = *n;
        });
        let mut state = self.login.lock().await;
        if matches!(*state, Login::Waiting { .. }) {
            *state = Login::Idle;
            return Ok(AccountStatus::SignedOut);
        }
        if self.aborted.load(Ordering::Acquire) >= id {
            return Ok(AccountStatus::SignedOut);
        }
        // Redemption or startup restore may already have found a session before Cancel.
        state.restore(self.site()?).await
    }

    async fn start_sign_in(&self) -> Result<AccountStatus> {
        let site = self.site()?;
        let mut cancelled = self.cancel.subscribe();
        let mut state = self.login.lock().await;
        if let Login::Waiting { request: login, .. } = &*state
            && login.expires > Instant::now()
        {
            return Ok(login.status(&site.origin));
        }
        // A locked store may already contain a session. Never replace an unreadable entry.
        let persist = match state.restore(site).await {
            Ok(AccountStatus::SignedOut) => true,
            Err(STORAGE) => false,
            result => return result,
        };
        let login = tokio::select! {
            biased;
            _ = cancelled.changed() => {
                self.aborted.store(*cancelled.borrow(), Ordering::Release);
                return Ok(AccountStatus::SignedOut);
            }
            result = site.issue() => match result {
                Ok(login) => login,
                Err(error) => {
                    if cancelled.has_changed().unwrap_or(false) {
                        self.aborted
                            .store(*cancelled.borrow_and_update(), Ordering::Release);
                    }
                    return Err(error);
                }
            },
        };
        // Never follow a URL supplied by the API or WebView. Only the public user code leaves Rust.
        let url = format!("{}/device?user_code={}", site.origin, login.code);
        // The desktop also shows the manual entry URL in case the system has no default browser.
        let _ = tauri::async_runtime::spawn_blocking(move || open::that_detached(url)).await;
        let status = login.status(&site.origin);
        *state = Login::Waiting {
            request: login,
            persist,
        };
        Ok(status)
    }

    async fn status(&self) -> Result<AccountStatus> {
        let site = self.site()?;
        let mut state = self.login.lock().await;
        let Login::Waiting { request, .. } = &mut *state else {
            return state.restore(site).await;
        };
        let now = Instant::now();
        if now >= request.expires {
            *state = Login::Idle;
            return Err(EXPIRED);
        }
        if request.next.is_none_or(|next| next > now) {
            return Ok(request.status(&site.origin));
        }
        request.next = None;
        let code = request.device_code.clone();
        drop(state);

        let result = site.exchange(&code).await;
        let mut state = self.login.lock().await;
        let now = Instant::now();
        let (request, persist) = match &mut *state {
            Login::Waiting { request, persist }
                if request.device_code == code && now < request.expires =>
            {
                (request, *persist)
            }
            _ => {
                // A cancelled, expired or superseded exchange must never install a session.
                let expired =
                    matches!(&*state, Login::Waiting {request, ..} if request.device_code == code);
                if expired {
                    *state = Login::Idle;
                }
                drop(state);
                if let Ok(Poll::Authorized { token, .. }) = result {
                    let _ = site.revoke(&token).await;
                }
                return if expired {
                    Err(EXPIRED)
                } else {
                    Ok(AccountStatus::SignedOut)
                };
            }
        };
        let (token, mut status) = match result {
            Ok(Poll::Authorized { token, status }) => (token, status),
            Ok(outcome) => {
                let retry = match outcome {
                    Poll::Retry(delay) => Some(delay),
                    Poll::SlowDown => {
                        request.interval += Duration::from_secs(5);
                        None
                    }
                    _ => None,
                };
                request.schedule(now, retry);
                return Ok(request.status(&site.origin));
            }
            Err(error) => {
                *state = Login::Idle;
                return Err(error);
            }
        };
        *state = Login::Idle;
        if matches!(status, AccountStatus::SignedOut) {
            return Err(EXPIRED);
        }
        // A failed write falls back to native memory, never a plaintext file.
        if persist {
            let secret = token.clone();
            if site
                .credential(move |entry| entry.set_password(&secret))
                .await
                .is_ok()
            {
                return Ok(status);
            }
        }
        *state = Login::Temporary(token);
        if let AccountStatus::SignedIn { temporary, .. } = &mut status {
            *temporary = true;
        }
        Ok(status)
    }

    async fn sign_out(&self) -> Result<AccountStatus> {
        let site = self.site()?;
        let mut state = self.login.lock().await;
        let token = match std::mem::take(&mut *state) {
            Login::Waiting { .. } => None,
            Login::Temporary(token) => Some(token),
            Login::Idle => {
                let token = site.read().await?;
                if token.is_some() {
                    site.clear().await?;
                }
                token
            }
        };
        drop(state);
        if let Some(token) = token {
            site.revoke(&token)
                .await
                .map_err(|_| "ACCOUNT_LOCAL_ONLY")?;
        }
        Ok(AccountStatus::SignedOut)
    }
}

#[tauri::command]
pub async fn start_sign_in(account: State<'_, Account>) -> Result<AccountStatus> {
    account.start_sign_in().await
}

#[tauri::command]
pub async fn cancel_sign_in(account: State<'_, Account>) -> Result<AccountStatus> {
    account.cancel_sign_in().await
}

#[tauri::command]
pub async fn account_status(account: State<'_, Account>) -> Result<AccountStatus> {
    account.status().await
}

#[tauri::command]
pub async fn sign_out(account: State<'_, Account>) -> Result<AccountStatus> {
    account.sign_out().await
}

#[cfg(test)]
mod tests;
