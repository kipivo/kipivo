use anyhow::{Context, Result, bail, ensure};
use kipivo_runner::{Credentials, UserSession, api_url};
use reqwest::{Client, redirect::Policy};
use serde::Deserialize;
use serde_json::json;
use std::io::{self, Write};
use std::time::Duration;
use tokio::time::Instant;
use url::Url;

const RUNNER_CLIENT_ID: &str = "kipivo-cli";
const USER_CLIENT_ID: &str = "kipivo-cli-user";
const GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";

#[derive(Deserialize)]
struct DeviceCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    interval: u64,
    expires_in: u64,
}

#[derive(Deserialize)]
struct Token {
    runner_token: String,
    runner_id: Option<String>,
}

#[derive(Deserialize)]
struct OAuthError {
    error: String,
}

pub(super) fn client() -> Result<Client> {
    Ok(Client::builder()
        .redirect(Policy::none())
        .user_agent(concat!("kipivo-cli/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .build()?)
}

pub(super) async fn login(
    api: &str,
    name: &str,
    no_open: bool,
) -> Result<(Credentials, Option<String>)> {
    let name = name.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 200,
        "invalid runner name"
    );
    let (api_url, token) = device_flow::<Token>(
        api,
        RUNNER_CLIENT_ID,
        Some(name),
        "/api/auth/device/runner-token",
        no_open,
        false,
    )
    .await?;
    ensure!(!token.runner_token.is_empty(), "runner token was empty");
    Ok((
        Credentials {
            api_url,
            runner_token: token.runner_token,
        },
        token.runner_id,
    ))
}

pub(super) async fn login_user(api: &str, no_open: bool) -> Result<UserSession> {
    #[derive(Deserialize)]
    struct UserToken {
        access_token: String,
    }

    let (api_url, token) = device_flow::<UserToken>(
        api,
        USER_CLIENT_ID,
        None,
        "/api/auth/device/token",
        no_open,
        true,
    )
    .await?;
    Ok(UserSession {
        api_url,
        access_token: token.access_token,
        workspace_id: None,
    })
}

async fn device_flow<T: serde::de::DeserializeOwned>(
    api: &str,
    client_id: &str,
    name: Option<&str>,
    redeem: &str,
    no_open: bool,
    user: bool,
) -> Result<(String, T)> {
    let api = api_url(api)?;
    let client = client()?;
    let mut request = json!({ "client_id": client_id });
    if let Some(name) = name {
        request["runner_name"] = json!(name);
    }
    let response = client
        .post(api.join("/api/auth/device/code")?)
        .header("origin", api.origin().ascii_serialization())
        .json(&request)
        .send()
        .await?;
    let code: DeviceCode = response
        .error_for_status()?
        .json()
        .await
        .context("invalid device code response")?;
    let verification = Url::parse(&code.verification_uri)
        .map_err(|_| anyhow::anyhow!("invalid verification URL"))?;
    ensure!(
        verification.origin() == api.origin()
            && verification.username().is_empty()
            && verification.password().is_none()
            && verification.query().is_none()
            && verification.fragment().is_none(),
        "verification URL has a different origin"
    );
    ensure!(
        (4..=32).contains(&code.user_code.len())
            && code
                .user_code
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'),
        "invalid device verification code"
    );
    if user {
        eprintln!("Open {verification} and enter code {}", code.user_code);
    } else {
        println!("Open {verification} and enter code {}", code.user_code);
        io::stdout().flush()?;
    }
    if !no_open && open::that_detached(verification.as_str()).is_err() {
        eprintln!("Could not open a browser automatically. Open the address above.");
    }
    let deadline = Instant::now() + Duration::from_secs(code.expires_in.min(3600));
    let mut delay = Duration::from_secs(code.interval.clamp(1, 3600));
    let redeem = api.join(redeem)?;
    let payload = json!({ "client_id": client_id, "device_code": code.device_code, "grant_type": GRANT_TYPE });
    loop {
        let now = Instant::now();
        ensure!(
            delay < deadline.saturating_duration_since(now),
            "device code expired"
        );
        tokio::time::sleep(delay).await;
        let response = match client
            .post(redeem.clone())
            .header("origin", api.origin().ascii_serialization())
            .json(&payload)
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) if error.is_timeout() || error.is_connect() => {
                delay = (delay * 2).min(Duration::from_secs(60));
                continue;
            }
            Err(error) => return Err(error.into()),
        };
        if response.status().is_success() {
            let token = response
                .json()
                .await
                .map_err(|_| anyhow::anyhow!("invalid device token response"))?;
            return Ok((api.to_string(), token));
        }
        let status = response.status();
        if status.as_u16() == 429 {
            delay = Duration::from_secs(
                response
                    .headers()
                    .get("retry-after")
                    .and_then(|header| header.to_str().ok()?.parse::<u64>().ok())
                    .unwrap_or(5)
                    .max(delay.as_secs()),
            );
            continue;
        }
        let error: OAuthError = response
            .json()
            .await
            .with_context(|| format!("device redemption failed ({status})"))?;
        match error.error.as_str() {
            "authorization_pending" => {}
            "slow_down" => delay += Duration::from_secs(5),
            "access_denied" => bail!("device login was denied"),
            "expired_token" => bail!("device code expired"),
            _ => bail!("device redemption failed ({status})"),
        }
    }
}
