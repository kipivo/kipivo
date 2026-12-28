//! Bounded multi-turn agent loop combining streaming providers, secret masking,
//! recovery retries/fallbacks, tool execution, and cancellation.

use std::future::Future;
use std::time::Duration;

use reqwest::Client;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::context::{
    CompactionMode, MAX_CONTEXT_BYTES, context_bytes, plan_compaction, strip_thinking_blocks,
};
use crate::masking::SecretVault;
use crate::provider::{Delta, stream_completion};
use crate::recovery::{RecoveryAction, RecoveryAttempted, RecoveryInput, classify_recovery};
use crate::types::{Message, ProviderConfig, Role, ToolCall, ToolSpec, TurnEvent, Usage};

const MAX_TOOL_ROUNDS: usize = 16;
const MAX_TOOL_OUTPUT_BYTES: usize = 64 * 1024;

fn truncate_utf8(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

fn truncate_tool_output(raw: String) -> String {
    if raw.len() <= MAX_TOOL_OUTPUT_BYTES {
        return raw;
    }
    let prefix = truncate_utf8(&raw, MAX_TOOL_OUTPUT_BYTES);
    format!(
        "{prefix}\n...[tool output truncated: showing {} of {} bytes]",
        prefix.len(),
        raw.len()
    )
}

fn apply_compaction(messages: &mut Vec<Message>, budget: usize, mode: CompactionMode) -> bool {
    let Some(plan) = plan_compaction(messages, budget, mode) else {
        return false;
    };
    let mut rebuilt = Vec::with_capacity(plan.tail.len() + 2);
    rebuilt.push(plan.system);
    if !plan.transcript.trim().is_empty() {
        rebuilt.push(Message::text(
            Role::Assistant,
            format!("[Earlier conversation compacted]\n{}", plan.transcript),
        ));
    }
    rebuilt.extend(plan.tail);
    *messages = rebuilt;
    true
}

// Validate the whole batch before starting any side effects. The executors
// still own operation-specific checks and permission decisions.
fn check_calls(calls: &[ToolCall], tools: &[ToolSpec]) -> Result<(), String> {
    for call in calls {
        let spec = tools
            .iter()
            .find(|t| t.name == call.name)
            .ok_or("provider requested an unavailable tool")?;
        for key in spec.parameters["required"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let value = &call.arguments[key];
            if value.is_null()
                || (spec.parameters["properties"][key]["type"] == "string" && !value.is_string())
            {
                return Err("invalid required tool argument".into());
            }
        }
    }
    Ok(())
}

/// Separate tool text for the model from the local undo receipt for the user.
pub struct ToolOutput {
    pub text: String,
    pub undo_id: Option<String>,
}

impl From<String> for ToolOutput {
    fn from(text: String) -> Self {
        Self {
            text,
            undo_id: None,
        }
    }
}

pub trait ToolExecutor: Send + Sync {
    fn execute(
        &self,
        name: &str,
        arguments: &Value,
    ) -> impl Future<Output = Result<ToolOutput, String>> + Send;
}

pub struct NoopTools;

impl ToolExecutor for NoopTools {
    async fn execute(&self, name: &str, _: &Value) -> Result<ToolOutput, String> {
        Err(format!("tool not available: {name}"))
    }
}

pub struct TurnRequest {
    pub run_id: String,
    pub providers: Vec<ProviderConfig>,
    pub messages: Vec<Message>,
    pub tools: Vec<ToolSpec>,
}

/// A turn owns exactly one terminal event. The sink is awaited for every event,
/// including deltas, so a slow consumer cannot build an unbounded queue.
pub async fn run_turn<F>(
    http: &Client,
    req: TurnRequest,
    executor: &impl ToolExecutor,
    mut emit: impl FnMut(TurnEvent) -> F,
    cancel: CancellationToken,
) -> Result<String, String>
where
    F: Future<Output = Result<(), String>>,
{
    let run_id = req.run_id.clone();
    emit(TurnEvent::Started {
        run_id: run_id.clone(),
    })
    .await?;
    match run_loop(http, req, executor, &mut emit, &cancel).await {
        Ok((text, usage)) => {
            emit(TurnEvent::Done {
                run_id,
                text: text.clone(),
                usage,
            })
            .await?;
            Ok(text)
        }
        Err(message) => {
            emit(TurnEvent::Error {
                run_id,
                message: message.clone(),
            })
            .await?;
            Err(message)
        }
    }
}

async fn run_loop<F>(
    http: &Client,
    req: TurnRequest,
    executor: &impl ToolExecutor,
    emit: &mut impl FnMut(TurnEvent) -> F,
    cancel: &CancellationToken,
) -> Result<(String, Usage), String>
where
    F: Future<Output = Result<(), String>>,
{
    if req.providers.is_empty() {
        return Err("no provider configured".into());
    }
    let mut vault = SecretVault::new();
    let mut messages = req.messages;
    let mut total_usage = Usage::default();
    let mut step = 0;
    let run_id = req.run_id;
    let mut provider_index = 0;
    for _round in 0..MAX_TOOL_ROUNDS {
        let budget = req.providers[provider_index]
            .context_window
            .unwrap_or(128_000);
        apply_compaction(&mut messages, budget, CompactionMode::Auto);
        if context_bytes(&messages) > MAX_CONTEXT_BYTES {
            return Err("turn context exceeds 8 MiB limit".into());
        }
        let mut attempted = RecoveryAttempted {
            fallback_index: provider_index,
            ..Default::default()
        };
        let reply = loop {
            let provider = &req.providers[attempted.fallback_index];
            let request =
                stream_completion(http, provider, &messages, &req.tools, &mut vault, |delta| {
                    emit(match delta {
                        Delta::Text(delta) => TurnEvent::TextDelta {
                            run_id: run_id.clone(),
                            delta,
                        },
                        Delta::Thinking(delta) => TurnEvent::ThinkingDelta {
                            run_id: run_id.clone(),
                            provider_index: attempted.fallback_index,
                            delta,
                        },
                    })
                });
            let result = cancel
                .run_until_cancelled(request)
                .await
                .ok_or("cancelled")?;
            let err = match result {
                Ok(reply) => {
                    provider_index = attempted.fallback_index;
                    break reply;
                }
                Err(err) => err,
            };
            let action = classify_recovery(
                &mut attempted,
                RecoveryInput {
                    stop_reason_is_error: true,
                    error_message: &err.message,
                    has_streamed_output: err.streamed_output,
                    fallback_count: req.providers.len() - 1,
                },
            );
            match action {
                Some(RecoveryAction::StripThinking) if strip_thinking_blocks(&mut messages) => {}
                Some(RecoveryAction::Compact)
                    if apply_compaction(
                        &mut messages,
                        provider.context_window.unwrap_or(128_000),
                        CompactionMode::Overflow,
                    ) => {}
                Some(RecoveryAction::RetryTransient { delay_ms }) => {
                    cancel
                        .run_until_cancelled(tokio::time::sleep(Duration::from_millis(delay_ms)))
                        .await
                        .ok_or("cancelled")?;
                }
                Some(RecoveryAction::SwitchFallback { .. }) => {
                    // Continuation fields are scoped to the provider that issued them.
                    strip_thinking_blocks(&mut messages);
                }
                _ => return Err(err.message),
            }
        };

        total_usage.input_tokens = total_usage
            .input_tokens
            .saturating_add(reply.usage.input_tokens);
        total_usage.output_tokens = total_usage
            .output_tokens
            .saturating_add(reply.usage.output_tokens);
        total_usage.total_tokens = total_usage
            .total_tokens
            .saturating_add(reply.usage.total_tokens);
        emit(TurnEvent::Usage {
            run_id: run_id.clone(),
            usage: total_usage,
        })
        .await?;
        let calls = reply.tool_calls();
        if calls.is_empty() {
            return Ok((reply.joined_text(), total_usage));
        }
        check_calls(&calls, &req.tools)?;
        messages.push(reply);
        for call in calls {
            if cancel.is_cancelled() {
                return Err("cancelled".into());
            }
            step += 1;
            emit(TurnEvent::ToolStart {
                run_id: run_id.clone(),
                step,
                name: call.name.clone(),
            })
            .await?;
            let result = cancel
                .run_until_cancelled(executor.execute(&call.name, &call.arguments))
                .await;
            let ok = matches!(result, Some(Ok(_)));
            let undo_id = result
                .as_ref()
                .and_then(|r| r.as_ref().ok())
                .and_then(|out| out.undo_id.clone());
            emit(TurnEvent::ToolEnd {
                run_id: run_id.clone(),
                step,
                name: call.name.clone(),
                ok,
                undo_id,
            })
            .await?;
            let output = match result.ok_or("cancelled")? {
                Ok(output) => truncate_tool_output(output.text),
                Err(error) => truncate_tool_output(error),
            };
            messages.push(Message::tool_result(call.id, call.name, output, !ok));
        }
    }
    Err("tool call round limit reached".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{ProviderApi, Role};
    use serde_json::json;
    use std::future::ready;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct EchoTool;
    impl ToolExecutor for EchoTool {
        async fn execute(&self, name: &str, arguments: &Value) -> Result<ToolOutput, String> {
            Ok(format!("{name}:{arguments}").into())
        }
    }

    #[tokio::test]
    async fn streams_tool_call_then_final_answer_with_secret_masking() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            // Round 1: return a tool call.
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = s1.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]);
            assert!(!req_text.contains("sk-ant-api03-secretvalue1234567890abcdef"));
            let sse1 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"echo\",\"arguments\":\"{\\\"k\\\":\\\"__KIPIVO_SECRET_1__\\\"}\"}}]}}]}\n\n",
                "data: {\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n\n",
                "data: [DONE]\n\n"
            );
            s1.write_all(sse1.as_bytes()).await.unwrap();
            drop(s1);

            // Round 2: return final text referencing the masked placeholder.
            let (mut s2, _) = listener.accept().await.unwrap();
            let _ = s2.read(&mut buf).await.unwrap();
            let sse2 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"done: \"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"__KIPIVO_SECRET_1__\"}}]}\n\n",
                "data: {\"usage\":{\"prompt_tokens\":20,\"completion_tokens\":4,\"total_tokens\":24}}\n\n",
                "data: [DONE]\n\n"
            );
            s2.write_all(sse2.as_bytes()).await.unwrap();
        });

        let mut events = Vec::new();
        let secret = "sk-ant-api03-secretvalue1234567890abcdef";
        let result = run_turn(
            &Client::new(),
            TurnRequest {
                run_id: "run-1".into(),
                providers: vec![ProviderConfig {
                    api: ProviderApi::OpenAiChat,
                    base_url: format!("http://{addr}/v1"),
                    api_key: "test-key".into(),
                    model: "gpt-test".into(),
                    max_tokens: Some(128),
                    reasoning_effort: Default::default(),
                    context_window: None,
                }],
                messages: vec![Message::text(Role::User, format!("check {secret}"))],
                tools: vec![ToolSpec {
                    name: "echo".into(),
                    description: "echo".into(),
                    parameters: json!({"type":"object"}),
                }],
            },
            &EchoTool,
            |event| {
                events.push(event);
                ready(Ok(()))
            },
            CancellationToken::new(),
        )
        .await
        .expect("turn succeeds");

        assert!(result.contains(secret));
        let mut saw_tool_start = false;
        let mut saw_done = false;
        for ev in events {
            match ev {
                TurnEvent::ToolStart { name, .. } if name == "echo" => saw_tool_start = true,
                TurnEvent::Done { text, .. } if text == format!("done: {secret}") => {
                    saw_done = true
                }
                _ => {}
            }
        }
        assert!(saw_tool_start && saw_done);
    }

    #[test]
    fn truncates_oversized_tool_output_on_utf8_boundary() {
        let big = "中".repeat(MAX_TOOL_OUTPUT_BYTES);
        let truncated = truncate_tool_output(big);
        assert!(truncated.contains("[tool output truncated:"));
        assert!(truncated.len() < MAX_TOOL_OUTPUT_BYTES + 128);
    }

    #[tokio::test]
    async fn compacts_context_and_retries_on_overflow() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let _ = s1.read(&mut buf).await.unwrap();
            let err_resp = concat!(
                "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n",
                "{\"error\":{\"message\":\"context_length_exceeded: maximum context length reached\"}}"
            );
            s1.write_all(err_resp.as_bytes()).await.unwrap();
            drop(s1);

            let (mut s2, _) = listener.accept().await.unwrap();
            let n = s2.read(&mut buf).await.unwrap();
            let req2 = String::from_utf8_lossy(&buf[..n]);
            assert!(req2.contains("[Earlier conversation compacted]"));
            let sse2 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"recovered\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            s2.write_all(sse2.as_bytes()).await.unwrap();
        });

        let result = run_turn(
            &Client::new(),
            TurnRequest {
                run_id: "run-compact".into(),
                providers: vec![ProviderConfig {
                    api: ProviderApi::OpenAiChat,
                    base_url: format!("http://{addr}/v1"),
                    api_key: "test-key".into(),
                    model: "gpt-test".into(),
                    max_tokens: Some(128),
                    reasoning_effort: Default::default(),
                    context_window: Some(4096),
                }],
                messages: vec![
                    Message::text(Role::System, "sys"),
                    Message::text(Role::User, "old question"),
                    Message::text(Role::Assistant, "old answer"),
                    Message::text(Role::User, "latest question"),
                ],
                tools: vec![],
            },
            &NoopTools,
            |_| ready(Ok(())),
            CancellationToken::new(),
        )
        .await
        .expect("compaction retry should succeed");

        assert_eq!(result, "recovered");
    }

    #[test]
    fn validates_all_writes_before_starting_the_first() {
        let tools = [ToolSpec {
            name: "write_file".into(),
            description: String::new(),
            parameters: json!({"required":["path", "text"], "properties":{"text":{"type":"string"}}}),
        }];
        let call = |arguments| ToolCall {
            id: String::new(),
            name: "write_file".into(),
            arguments,
        };
        let first = call(json!({"path":"one", "text":""}));
        assert!(check_calls(std::slice::from_ref(&first), &tools).is_ok());
        assert!(check_calls(&[first.clone(), call(json!({"path":"two"}))], &tools).is_err());
        assert!(check_calls(&[first, call(json!({"path":"two","text":false}))], &tools).is_err());
    }

    struct SlowTool(CancellationToken);
    impl ToolExecutor for SlowTool {
        async fn execute(&self, _: &str, _: &Value) -> Result<ToolOutput, String> {
            // Only signal cancellation once the tool future has actually been polled.
            self.0.cancel();
            std::future::pending().await
        }
    }

    #[tokio::test]
    async fn cancels_in_flight_tool_execution_immediately() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let (mut s1, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = s1.read(&mut buf).await.unwrap();
            let sse1 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"slow\",\"arguments\":\"{}\"}}]}}]}\n\n",
                "data: [DONE]\n\n"
            );
            s1.write_all(sse1.as_bytes()).await.unwrap();
        });

        let cancel = CancellationToken::new();
        let mut ordered = Vec::new();
        let err = tokio::time::timeout(
            Duration::from_secs(3),
            run_turn(
                &Client::new(),
                TurnRequest {
                    run_id: "run-cancel".into(),
                    providers: vec![ProviderConfig {
                        api: ProviderApi::OpenAiChat,
                        base_url: format!("http://{addr}/v1"),
                        api_key: "test-key".into(),
                        model: "gpt-test".into(),
                        max_tokens: Some(128),
                        reasoning_effort: Default::default(),
                        context_window: None,
                    }],
                    messages: vec![Message::text(Role::User, "run slow tool")],
                    tools: vec![ToolSpec {
                        name: "slow".into(),
                        description: "slow".into(),
                        parameters: json!({"type":"object"}),
                    }],
                },
                &SlowTool(cancel.clone()),
                |event| {
                    ordered.push(event);
                    ready(Ok(()))
                },
                cancel,
            ),
        )
        .await
        .expect("in-flight tool did not stop")
        .expect_err("cancelled turn should fail");

        assert!(matches!(
            ordered.as_slice(),
            [
                ..,
                TurnEvent::ToolEnd { ok: false, .. },
                TurnEvent::Error { .. }
            ]
        ));
        assert_eq!(err, "cancelled");
    }
}
