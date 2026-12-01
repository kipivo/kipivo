use anyhow::{Context, Result, ensure};
use kipivo_runner::{Home, UserSession, api_url};
use reqwest::{Client, Response, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{fmt, time::Duration};
use url::Url;

#[derive(Clone)]
pub struct Rpc {
    client: Client,
    pub origin: Url,
    token: String,
}

#[derive(Deserialize)]
struct Envelope {
    json: Value,
}

#[derive(Debug)]
struct Failure {
    method: String,
    status: Option<StatusCode>,
    guidance: &'static str,
}

impl fmt::Display for Failure {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "{}: {}", self.method, self.guidance)?;
        if let Some(status) = self.status {
            write!(out, " (HTTP {})", status.as_u16())?;
        }
        Ok(())
    }
}

impl std::error::Error for Failure {}

pub fn unauthorized(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<Failure>()
        .is_some_and(|failure| failure.status == Some(StatusCode::UNAUTHORIZED))
}

pub fn transient(error: &anyhow::Error) -> bool {
    error.downcast_ref::<Failure>().is_some_and(|failure| {
        failure.status.is_none_or(|status| {
            status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS
        })
    })
}

impl Rpc {
    pub fn load(home: &Home) -> Result<(Self, UserSession)> {
        let session = home
            .user_session()?
            .context("run kipivo auth login first")?;
        let rpc = Self::new(&session)?;
        Ok((rpc, session))
    }

    pub fn new(session: &UserSession) -> Result<Self> {
        ensure!(
            !session.access_token.starts_with("kr_"),
            "expected a user session"
        );
        Ok(Self {
            client: super::api::client()?,
            origin: api_url(&session.api_url)?,
            token: session.access_token.clone(),
        })
    }

    pub async fn call(&self, method: &str, input: Value) -> Result<Value> {
        let response = self
            .client
            .post(self.origin.join(&format!("/rpc/{method}"))?)
            .bearer_auth(&self.token)
            .json(&json!({"json": input}))
            .send()
            .await
            .map_err(|_| Failure {
                method: method.into(),
                status: None,
                guidance: "could not reach the control plane",
            })?;
        if !response.status().is_success() {
            let status = response.status();
            let error = response.json::<Envelope>().await.ok();
            let code = error
                .as_ref()
                .and_then(|envelope| envelope.json.get("code"))
                .and_then(Value::as_str);
            let guidance = match (status, code) {
                (StatusCode::UNAUTHORIZED, _) => {
                    "session expired or revoked; run kipivo auth login"
                }
                (StatusCode::FORBIDDEN, _) => "insufficient workspace permissions",
                (StatusCode::NOT_FOUND, _) => "resource or endpoint unavailable",
                (StatusCode::TOO_MANY_REQUESTS, _) => "rate limit reached; try again later",
                (_, Some("STALE_HEAD")) => "run changed; review the current diff and try again",
                (_, Some("TRUNCATED_DIFF_UNCONFIRMED")) => {
                    "review the diff and pass --confirm-truncated"
                }
                (_, Some("INVALID_RUN_TRANSITION")) => {
                    "action is unavailable in the current run state"
                }
                (_, Some("MERGE_STRATEGY_UNSUPPORTED")) => {
                    "runner does not support the project's merge strategy"
                }
                (_, Some("VALIDATION_ERROR" | "BAD_REQUEST")) => "invalid input",
                (StatusCode::CONFLICT, _) => {
                    "action conflicts with the current state or runner capabilities"
                }
                _ => "request failed",
            };
            return Err(Failure {
                method: method.into(),
                status: Some(status),
                guidance,
            }
            .into());
        }
        response
            .json::<Envelope>()
            .await
            .map(|value| value.json)
            .map_err(|_| anyhow::anyhow!("{method}: invalid control plane response"))
    }

    pub async fn sessions(&self) -> Result<Vec<Value>> {
        self.list("account/listSessions", json!({})).await
    }

    pub async fn list(&self, method: &str, input: Value) -> Result<Vec<Value>> {
        let value = self.call(method, input).await?;
        serde_json::from_value(value).map_err(|_| anyhow::anyhow!("{method}: expected a list"))
    }

    pub async fn download_diff(&self, file: &str) -> Result<String> {
        let mut response = self
            .client
            .get(self.origin.join(&format!("/api/files/{file}"))?)
            .bearer_auth(&self.token)
            .send()
            .await?
            .error_for_status()?;
        const LIMIT: usize = 25 * 1024 * 1024;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= LIMIT,
                "diff exceeds size limit"
            );
            bytes.extend_from_slice(&chunk);
        }
        Ok(String::from_utf8(bytes)?)
    }

    pub async fn stream(&self, topic: &str) -> Result<Response> {
        let mut endpoint = self.origin.join("/sse")?;
        endpoint.query_pairs_mut().append_pair("topic", topic);
        let stream = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(Duration::from_secs(35))
            .build()?;
        let response = tokio::time::timeout(
            Duration::from_secs(5),
            stream
                .get(endpoint)
                .bearer_auth(&self.token)
                .header("Accept", "text/event-stream")
                .send(),
        )
        .await??;
        ensure!(
            response.status().is_success()
                && response
                    .headers()
                    .get("content-type")
                    .and_then(|header| header.to_str().ok())
                    .is_some_and(|value| value.split(';').next() == Some("text/event-stream")),
            "SSE unavailable"
        );
        Ok(response)
    }
}
