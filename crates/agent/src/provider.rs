//! Provider transport and stream lifecycle. Wire formats live in request and response.

mod request;
mod response;
#[cfg(test)]
mod tests;

use std::error::Error as StdError;
use std::future::Future;
use std::io;
use std::num::NonZeroUsize;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Client;
use reqwest::header::HeaderMap;
use sse_core::{SseDecoder, SseEvent, SseStream, SseStreamError};

use crate::masking::SecretVault;
use crate::recovery::{
    is_overflow_rejection, is_quota_exhausted, is_thinking_rejection_error,
    is_transient_provider_error,
};
use crate::types::{Message, ProviderConfig, ToolSpec};
use response::Completion;

const MAX_REPLY_BYTES: usize = 2 * 1024 * 1024;
const MAX_SSE_EVENT_BYTES: usize = 4 * 1024 * 1024;
const MAX_STREAM_BYTES: usize = 16 * 1024 * 1024;
const MAX_ERROR_BYTES: usize = 8 * 1024;
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub struct ProviderError {
    pub message: String,
    pub streamed_output: bool,
    pub retry_after_ms: Option<u64>,
}

pub enum Delta {
    Text(String),
    Thinking(String),
}

/// Desktop, local CLI and provider probes use the same connection and idle timeouts.
pub fn http_client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "cannot initialize provider HTTP client".into())
}

// Error bodies can contain prompts, headers or service-specific diagnostics.
// Keep enough information for recovery without forwarding the body to callers.
fn failure_kind(details: &str) -> &'static str {
    if is_quota_exhausted(details) {
        "quota exhausted"
    } else if is_overflow_rejection(details) {
        "context_length_exceeded"
    } else if is_thinking_rejection_error(details) {
        "invalid thinking signature"
    } else if is_transient_provider_error(details) {
        "service unavailable"
    } else {
        "provider rejected request"
    }
}

fn parse_retry_after_ms(headers: &HeaderMap) -> Option<u64> {
    if let Some(raw) = headers.get("retry-after-ms").and_then(|v| v.to_str().ok())
        && let Ok(ms) = raw.trim().parse::<f64>()
        && ms.is_finite()
        && ms >= 0.0
    {
        return Some(ms.round() as u64);
    }
    if let Some(raw) = headers.get("retry-after").and_then(|v| v.to_str().ok())
        && let Ok(secs) = raw.trim().parse::<f64>()
        && secs.is_finite()
        && secs >= 0.0
    {
        return Some((secs * 1000.0).round() as u64);
    }
    None
}

fn is_connection_refused(err: &reqwest::Error) -> bool {
    let mut source = err.source();
    while let Some(inner) = source {
        if let Some(io_err) = inner.downcast_ref::<io::Error>()
            && io_err.kind() == io::ErrorKind::ConnectionRefused
        {
            return true;
        }
        source = inner.source();
    }
    false
}

struct SendError {
    message: String,
    retry_after_ms: Option<u64>,
}

async fn send(req: reqwest::RequestBuilder) -> Result<reqwest::Response, SendError> {
    let mut response = req.send().await.map_err(|e| {
        let message = if is_connection_refused(&e) {
            "fetch failed: connection refused"
        } else if e.is_timeout() {
            "fetch failed: timed out"
        } else {
            "fetch failed"
        };
        SendError {
            message: message.into(),
            retry_after_ms: None,
        }
    })?;
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let retry_after_ms = parse_retry_after_ms(response.headers());
    let mut body = Vec::new();
    while body.len() < MAX_ERROR_BYTES
        && let Ok(Some(chunk)) = response.chunk().await
    {
        body.extend_from_slice(&chunk[..chunk.len().min(MAX_ERROR_BYTES - body.len())]);
    }
    let kind = failure_kind(&String::from_utf8_lossy(&body));
    Err(SendError {
        message: format!("HTTP {}: {kind}", status.as_u16()),
        retry_after_ms,
    })
}

/// Await each downstream write so a slow client applies backpressure to the HTTP stream.
/// The caller can cancel the entire operation, including a pending error body or sink.
pub async fn stream_completion<F>(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
    vault: &mut SecretVault,
    emit: impl FnMut(Delta) -> F,
) -> Result<Message, ProviderError>
where
    F: Future<Output = Result<(), String>>,
{
    stream_completion_with_idle_timeout(
        http,
        config,
        messages,
        tools,
        vault,
        STREAM_IDLE_TIMEOUT,
        emit,
    )
    .await
}

/// Stream a provider completion with a keepalive-resistant inactivity deadline
/// (adapted from Alma `server-go/internal/turns/watchdog.go`): SSE keepalive
/// / retry frames never reset the deadline; only real message events do.
async fn stream_completion_with_idle_timeout<F>(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
    vault: &mut SecretVault,
    idle_timeout: Duration,
    mut emit: impl FnMut(Delta) -> F,
) -> Result<Message, ProviderError>
where
    F: Future<Output = Result<(), String>>,
{
    let mut streamed_output = false;
    let mut retry_after_ms = None;
    let result: Result<Message, String> = async {
        let req = request::build(http, config, messages, tools, vault);
        let response = match send(req).await {
            Ok(resp) => resp,
            Err(err) => {
                retry_after_ms = err.retry_after_ms;
                return Err(err.message);
            }
        };
        let decoder = SseDecoder::with_limit(NonZeroUsize::new(MAX_SSE_EVENT_BYTES).unwrap());
        let mut events = SseStream::with_decoder(decoder);
        events.attach(response.bytes_stream());
        let mut reply = Completion::default();
        let mut text = vault.stream_unmasker(MAX_REPLY_BYTES);
        let mut thinking = vault.stream_unmasker(MAX_REPLY_BYTES);
        let mut remaining = MAX_STREAM_BYTES;
        let mut idle_deadline = tokio::time::Instant::now() + idle_timeout;
        loop {
            let next_event = tokio::time::timeout_at(idle_deadline, events.next())
                .await
                .map_err(|_| "provider stream timed out waiting for data".to_string())?;
            let Some(event) = next_event else {
                break;
            };
            let event = match event {
                // Keepalives/retry hints prove the socket is open but NOT that
                // the model is making progress; do not extend idle_deadline.
                Ok(SseEvent::Retry(_)) => continue,
                Ok(SseEvent::Message(event)) => {
                    idle_deadline = tokio::time::Instant::now() + idle_timeout;
                    event
                }
                Err(SseStreamError::PayloadTooLarge(_)) => {
                    return Err("SSE event exceeds 4 MiB limit".into());
                }
                Err(SseStreamError::Inner(_)) => return Err("provider stream interrupted".into()),
            };
            remaining = remaining
                .checked_sub(event.data.len() + event.event.len() + 1)
                .ok_or("provider stream exceeds 16 MiB limit")?;
            let frame = reply.parse(config.api, &event.event, &event.data)?;
            let visible = text.push(&frame.text)?;
            let reasoning = thinking.push(&frame.thinking)?;
            if !reasoning.is_empty() {
                reply.push_thinking(&reasoning)?;
                streamed_output = true;
                emit(Delta::Thinking(reasoning)).await?;
            }
            if !visible.is_empty() {
                reply.push_text(&visible)?;
                streamed_output = true;
                emit(Delta::Text(visible)).await?;
            }
            if frame.done {
                break;
            }
        }
        if !reply.finished {
            return Err("provider stream ended before completion".into());
        }
        let tail = thinking.flush();
        if !tail.is_empty() {
            reply.push_thinking(&tail)?;
            streamed_output = true;
            emit(Delta::Thinking(tail)).await?;
        }
        let tail = text.flush();
        if !tail.is_empty() {
            reply.push_text(&tail)?;
            streamed_output = true;
            emit(Delta::Text(tail)).await?;
        }
        reply.into_message(vault)
    }
    .await;
    result.map_err(|message| ProviderError {
        message,
        streamed_output,
        retry_after_ms,
    })
}
