use anyhow::{Context, Result, bail, ensure};
use kipivo_runner::{Credentials, Repository, api_url};
use reqwest::{Client, redirect::Policy};
use serde::Deserialize;
use serde_json::json;
use std::io::{self, Write};
use std::time::Duration;
use tokio::time::Instant;
use url::Url;

const DEVICE_CLIENT_ID: &str = "kipivo-cli";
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

fn client() -> Result<Client> {
    Ok(Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?)
}

pub(super) async fn login(
    api: &str,
    name: &str,
    no_open: bool,
) -> Result<(Credentials, Option<String>)> {
    let api = api_url(api)?;
    let client = client()?;
    let name = name.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 200,
        "invalid runner name"
    );
    let response = client
        .post(api.join("/api/auth/device/code")?)
        .header("origin", api.origin().ascii_serialization())
        .json(&json!({ "client_id": DEVICE_CLIENT_ID, "runner_name": name }))
        .send()
        .await?;
    let code: DeviceCode = response
        .error_for_status()?
        .json()
        .await
        .context("invalid device code response")?;
    let verification = Url::parse(&code.verification_uri).context("invalid verification URL")?;
    ensure!(
        verification.origin() == api.origin()
            && verification.username().is_empty()
            && verification.password().is_none(),
        "verification URL has a different origin"
    );
    println!("Open {verification} and enter code {}", code.user_code);
    io::stdout().flush()?;
    if !no_open && open::that_detached(verification.as_str()).is_err() {
        eprintln!("Could not open a browser automatically. Open the address above.");
    }
    let deadline = Instant::now() + Duration::from_secs(code.expires_in.min(3600));
    let mut delay = Duration::from_secs(code.interval.max(1));
    let redeem = api.join("/api/auth/device/runner-token")?;
    let payload = json!({ "client_id": DEVICE_CLIENT_ID, "device_code": code.device_code, "grant_type": GRANT_TYPE });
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
            let token: Token = response
                .json()
                .await
                .context("invalid runner registration response")?;
            ensure!(!token.runner_token.is_empty(), "runner token was empty");
            return Ok((
                Credentials {
                    api_url: api.to_string(),
                    runner_token: token.runner_token,
                },
                token.runner_id,
            ));
        }
        let status = response.status();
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Project {
    pub(super) id: String,
    pub(super) repo_url: String,
    pub(super) default_branch: String,
}

pub(super) async fn link(credentials: &Credentials, repo: &Repository) -> Result<Project> {
    #[derive(Deserialize)]
    struct Linked {
        project: Project,
    }
    #[derive(Deserialize)]
    struct Envelope {
        json: Linked,
    }
    let local_path = repo
        .path
        .to_str()
        .context("repository path must be UTF-8")?;
    let endpoint = api_url(&credentials.api_url)?.join("/rpc/binding/link")?;
    let response = client()?
        .post(endpoint)
        .bearer_auth(&credentials.runner_token)
        .json(&json!({"json": {
            "repoUrl": repo.repo_url, "defaultBranch": repo.default_branch, "localPath": local_path,
        }}))
        .send()
        .await?;
    ensure!(
        response.status().is_success(),
        "binding.link failed ({})",
        response.status()
    );
    let result: Envelope = response
        .json()
        .await
        .context("invalid binding.link response")?;
    Ok(result.json.project)
}
