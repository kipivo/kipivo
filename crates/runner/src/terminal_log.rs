use std::sync::{Arc, Mutex};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::{
    attachments::{AttachmentClient, MAX_FILE_BYTES},
    wire::MAX_ARTIFACT_BYTES,
};

#[derive(Clone, Default)]
pub(crate) struct TerminalLog(Arc<Mutex<Capture>>);

#[derive(Default)]
struct Capture {
    content: String,
    truncated: bool,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct RawLogArtifact {
    pub(crate) content: String,
    pub(crate) truncated: bool,
    pub(crate) file_id: Option<String>,
}

impl TerminalLog {
    pub(crate) fn record(&self, text: &str) {
        if text.is_empty() {
            return;
        }
        let mut capture = self.0.lock().expect("terminal capture lock");
        if !capture.content.is_empty() && !capture.content.ends_with('\n') {
            capture.content.push('\n');
        }
        let remaining = (MAX_FILE_BYTES as usize).saturating_sub(capture.content.len());
        let end = text.floor_char_boundary(remaining);
        capture.content.push_str(&text[..end]);
        capture.truncated |= end < text.len();
    }

    pub(crate) fn mark_truncated(&self) {
        self.0.lock().expect("terminal capture lock").truncated = true;
    }

    pub(crate) async fn finish(
        &self,
        run_id: &str,
        transport: Option<&AttachmentClient>,
        deadline: Instant,
        cancel: &CancellationToken,
    ) -> Option<RawLogArtifact> {
        let capture = std::mem::take(&mut *self.0.lock().expect("terminal capture lock"));
        if capture.content.is_empty() || cancel.is_cancelled() {
            return None;
        }
        let token = transport.and_then(AttachmentClient::bearer_token);
        let mut content = scrub(&capture.content, token);
        let truncated = capture.truncated || content.len() > MAX_ARTIFACT_BYTES;
        let file_id = if let Some(client) = transport
            && !capture.truncated
            && content.len() > MAX_ARTIFACT_BYTES
            && content.len() <= MAX_FILE_BYTES as usize
        {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => return None,
                result = tokio::time::timeout_at(
                    deadline,
                    client.upload_artifact(run_id, "raw_log", "terminal.log", "text/plain", content.clone().into_bytes()),
                ) => result.ok().and_then(Result::ok),
            }
        } else {
            None
        };
        content.truncate(content.floor_char_boundary(MAX_ARTIFACT_BYTES));
        Some(RawLogArtifact {
            content,
            truncated,
            file_id,
        })
    }
}

fn scrub(input: &str, runner_token: Option<&str>) -> String {
    let mut result = String::with_capacity(input.len());
    let mut in_private_key = false;
    for line in input.split_inclusive('\n') {
        let (safe, plain) = safe_terminal_line(line);
        let private_key = plain.contains("PRIVATE KEY-----");
        if in_private_key || private_key || looks_sensitive(&plain, runner_token) {
            result.push_str("[redacted]");
            if line.ends_with('\n') {
                result.push('\n');
            }
        } else {
            result.push_str(&safe);
        }
        if private_key {
            in_private_key = plain.contains("-----BEGIN");
        }
    }
    result
}

pub(crate) fn looks_sensitive(text: &str, runner_token: Option<&str>) -> bool {
    let lower = text.to_ascii_lowercase();
    runner_token.is_some_and(|token| !token.is_empty() && text.contains(token))
        || [
            "kr_",
            "kip_",
            "runner_token",
            "runner-token",
            "runnertoken",
            "password",
            "passwd",
            "authorization",
            "api_key",
            "api-key",
            "apikey",
            "client_secret",
            "access_token",
            "access-token",
            "refresh_token",
            "secret",
            "github_pat_",
            "ghp_",
            "gho_",
            "ghs_",
            "ghu_",
            "xoxb-",
            "xoxp-",
            "sk-",
        ]
        .iter()
        .any(|marker| lower.contains(marker))
        || (text.contains("://") && text.contains('@'))
        || lower.split_ascii_whitespace().any(|word| {
            matches!(
                word.trim_matches(|ch: char| !ch.is_ascii_alphabetic()),
                "bearer" | "basic"
            )
        })
}

fn safe_terminal_line(line: &str) -> (String, String) {
    let mut safe = String::with_capacity(line.len());
    let mut plain = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            match chars.next() {
                Some('[') => {
                    let mut params = String::new();
                    let mut valid = true;
                    for ch in chars.by_ref() {
                        if ('@'..='~').contains(&ch) {
                            if ch == 'm' && valid {
                                safe.push_str("\u{1b}[");
                                safe.push_str(&params);
                                safe.push('m');
                            }
                            break;
                        }
                        valid &= (ch.is_ascii_digit() || ch == ';') && params.len() < 32;
                        if valid {
                            params.push(ch);
                        }
                    }
                }
                Some(']' | 'P' | '^' | '_') => {
                    let mut escape = false;
                    for ch in chars.by_ref() {
                        if ch == '\u{7}' || (escape && ch == '\\') {
                            break;
                        }
                        escape = ch == '\u{1b}';
                    }
                }
                _ => {}
            }
        } else if !ch.is_control() || ch == '\n' || ch == '\t' {
            safe.push(ch);
            plain.push(ch);
        }
    }
    (safe, plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_log_content_and_sgr_but_drops_terminal_instructions_and_secrets() {
        let input = concat!(
            "\u{1b}[32mREADY\u{1b}[0m\n",
            "\u{1b}]8;;https://example.test\u{1b}\\link\u{1b}]8;;\u{1b}\\\n",
            "\u{1b}[2Jtest=ok\n",
            "k\u{1b}[31mr_credential\n",
            "a proprietary-token-value\n",
            "-----BEGIN PRIVATE KEY-----\nkey-material\n-----END PRIVATE KEY-----\n",
            "postamble\n",
        );
        let safe = scrub(input, Some("proprietary-token-value"));
        assert_eq!(
            safe,
            "\u{1b}[32mREADY\u{1b}[0m\nlink\ntest=ok\n[redacted]\n[redacted]\n[redacted]\n[redacted]\n[redacted]\npostamble\n"
        );
    }
}

#[cfg(test)]
mod upload_test {
    use super::*;
    use anyhow::{Context, Result};
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    #[tokio::test]
    async fn uploads_the_full_redacted_log_when_the_inline_preview_is_too_small() -> Result<()> {
        const RUN: &str = "018f47ca-d1b0-7ec0-81a2-111111111111";
        const FILE: &str = "018f47ca-d1b0-7ec0-81a2-222222222222";
        const TOKEN: &str = "fixture-token-value";
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = reqwest::Url::parse(&format!("http://{}", listener.local_addr()?))?;
        let client = AttachmentClient::new(url, format!("Bearer {TOKEN}").parse()?)?;
        let reply =
            tokio::spawn(async move {
                let (socket, _) = listener.accept().await?;
                let mut socket = BufReader::new(socket);
                let mut header = String::new();
                socket.read_line(&mut header).await?;
                assert_eq!(
                    header,
                    format!("POST /api/runner/runs/{RUN}/artifacts/raw_log HTTP/1.1\r\n")
                );
                let mut size = None;
                loop {
                    header.clear();
                    if socket.read_line(&mut header).await? == 0 || header == "\r\n" {
                        break;
                    }
                    if let Some(value) = header.strip_prefix("content-length:") {
                        size = Some(value.trim().parse::<usize>()?);
                    }
                }
                let mut body = vec![0; size.context("missing content length")?];
                socket.read_exact(&mut body).await?;
                assert!(body.len() > MAX_ARTIFACT_BYTES);
                assert!(body.ends_with(b"\n[redacted]"));
                assert!(!String::from_utf8(body)?.contains(TOKEN));
                let response = serde_json::json!({"id": FILE}).to_string();
                socket.get_mut().write_all(format!(
                "HTTP/1.1 201 Created\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                response.len(), response,
            ).as_bytes()).await?;
                Ok::<_, anyhow::Error>(())
            });
        let terminal = TerminalLog::default();
        terminal.record(&"a".repeat(MAX_ARTIFACT_BYTES + 1));
        terminal.record(TOKEN);
        let artifact = terminal
            .finish(
                RUN,
                Some(&client),
                Instant::now() + std::time::Duration::from_secs(5),
                &CancellationToken::new(),
            )
            .await
            .context("missing raw artifact")?;
        assert_eq!(artifact.content.len(), MAX_ARTIFACT_BYTES);
        assert!(artifact.truncated);
        assert_eq!(artifact.file_id.as_deref(), Some(FILE));
        reply.await??;
        Ok(())
    }
}
