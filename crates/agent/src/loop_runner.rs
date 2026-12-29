//! Bounded multi-turn agent loop combining streaming providers, secret masking,
//! recovery retries/fallbacks, tool execution, and cancellation.

use std::collections::VecDeque;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::Client;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::context::{
    CompactionMode, MAX_CONTEXT_BYTES, TOOL_CLEAR_KEEP_RECENT, TOOL_CLEAR_MIN_BYTES,
    clear_old_tool_outputs, context_bytes, effective_input_budget, plan_compaction,
    strip_thinking_blocks, used_tokens,
};
use crate::masking::SecretVault;
use crate::provider::{Delta, stream_completion};
use crate::recovery::{RecoveryAction, RecoveryAttempted, RecoveryInput, classify_recovery};
use crate::repeat_guard::{RepeatGuard, RepeatVerdict};
use crate::types::{Message, ProviderConfig, Role, ToolCall, ToolSpec, TurnEvent, Usage};

const MAX_TOOL_ROUNDS: usize = 16;
const MAX_TOOL_OUTPUT_BYTES: usize = 64 * 1024;
const MAX_STEER_QUEUE: usize = 16;
pub const MAX_STEER_TEXT_BYTES: usize = 32 * 1024;

/// Bounded, thread-safe queue of mid-turn user steering instructions
/// (adapted from Alma's steering deferral pattern, MIT License, commit 83a9c6d29).
#[derive(Clone, Default)]
pub struct SteerQueue {
    inner: Arc<Mutex<VecDeque<String>>>,
}

impl SteerQueue {
    pub fn push(&self, text: String) -> Result<(), &'static str> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err("steering text is empty");
        }
        if trimmed.len() > MAX_STEER_TEXT_BYTES {
            return Err("steering text exceeds 32 KiB limit");
        }
        let mut guard = self.inner.lock().map_err(|_| "steer queue poisoned")?;
        if guard.len() >= MAX_STEER_QUEUE {
            return Err("steering queue is full");
        }
        guard.push_back(trimmed.to_owned());
        Ok(())
    }

    pub fn has_pending(&self) -> bool {
        self.inner.lock().map(|g| !g.is_empty()).unwrap_or(false)
    }

    pub fn drain(&self) -> Vec<String> {
        self.inner
            .lock()
            .map(|mut g| g.drain(..).collect())
            .unwrap_or_default()
    }
}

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
    if mode != CompactionMode::Manual {
        let auto_threshold = (budget as f64 * 0.85) as usize;
        let should_clear =
            mode == CompactionMode::Overflow || used_tokens(messages) >= auto_threshold;
        if should_clear {
            let cleared =
                clear_old_tool_outputs(messages, TOOL_CLEAR_KEEP_RECENT, TOOL_CLEAR_MIN_BYTES);
            if cleared > 0 && mode == CompactionMode::Auto && used_tokens(messages) < auto_threshold
            {
                return true;
            }
        }
    }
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
    emit: impl FnMut(TurnEvent) -> F,
    cancel: CancellationToken,
) -> Result<String, String>
where
    F: Future<Output = Result<(), String>>,
{
    run_turn_with_steer(http, req, executor, emit, cancel, None).await
}

/// Like `run_turn`, but also accepts a `SteerQueue` for mid-turn user
/// steering instructions. Pending steers defer unstarted tool calls with a
/// balanced synthetic tool result and fold immediately into the next round.
pub async fn run_turn_with_steer<F>(
    http: &Client,
    req: TurnRequest,
    executor: &impl ToolExecutor,
    mut emit: impl FnMut(TurnEvent) -> F,
    cancel: CancellationToken,
    steer: Option<SteerQueue>,
) -> Result<String, String>
where
    F: Future<Output = Result<(), String>>,
{
    let run_id = req.run_id.clone();
    emit(TurnEvent::Started {
        run_id: run_id.clone(),
    })
    .await?;
    match run_loop(http, req, executor, &mut emit, &cancel, steer.as_ref()).await {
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
    steer: Option<&SteerQueue>,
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
    let mut repeat_guard = RepeatGuard::default();
    let mut step = 0;
    let run_id = req.run_id;
    let mut provider_index = 0;
    for _round in 0..MAX_TOOL_ROUNDS {
        let active_provider = &req.providers[provider_index];
        let budget = effective_input_budget(
            active_provider.context_window.unwrap_or(128_000),
            active_provider.max_tokens,
        );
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
                    retry_after_ms: err.retry_after_ms,
                },
            );
            match action {
                Some(RecoveryAction::StripThinking) if strip_thinking_blocks(&mut messages) => {}
                Some(RecoveryAction::Compact)
                    if apply_compaction(
                        &mut messages,
                        effective_input_budget(
                            provider.context_window.unwrap_or(128_000),
                            provider.max_tokens,
                        ),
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
            provider_index,
            usage: total_usage,
            step_usage: reply.usage,
        })
        .await?;
        let calls = reply.tool_calls();
        if calls.is_empty() {
            let pending_steers = steer.map(SteerQueue::drain).unwrap_or_default();
            if pending_steers.is_empty() {
                return Ok((reply.joined_text(), total_usage));
            }
            messages.push(reply);
            for text in pending_steers {
                messages.push(Message::text(Role::User, text));
            }
            continue;
        }
        check_calls(&calls, &req.tools)?;
        messages.push(reply);
        for call in calls {
            if cancel.is_cancelled() {
                return Err("cancelled".into());
            }
            if steer.is_some_and(SteerQueue::has_pending) {
                // Keep tool-call / tool-result pairing balanced while skipping
                // unstarted work so the user's steering instruction takes effect immediately.
                messages.push(Message::tool_result(
                    call.id,
                    call.name,
                    "[Tool execution skipped because the user sent a new steering instruction.]",
                    false,
                ));
                continue;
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
            let mut output = match result.ok_or("cancelled")? {
                Ok(output) => truncate_tool_output(output.text),
                Err(error) => truncate_tool_output(error),
            };
            match repeat_guard.record(&call.name, &call.arguments, !ok, &output) {
                RepeatVerdict::Continue => {}
                RepeatVerdict::Warn => {
                    output.push_str(
                        "\n[Notice: You repeated this exact tool call with the same result. Try a different approach or answer the user directly.]",
                    );
                }
                RepeatVerdict::Stop { tool } => {
                    return Err(format!(
                        "repeated identical tool call without progress: {tool}"
                    ));
                }
            }
            messages.push(Message::tool_result(call.id, call.name, output, !ok));
        }
        if let Some(pending_steers) = steer.map(SteerQueue::drain) {
            for text in pending_steers {
                messages.push(Message::text(Role::User, text));
            }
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

    #[tokio::test]
    async fn reports_per_step_usage_separately_from_cumulative_usage() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let mut buf = vec![0u8; 4096];
            let (mut s1, _) = listener.accept().await.unwrap();
            let _ = s1.read(&mut buf).await.unwrap();
            let sse1 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"echo\",\"arguments\":\"{}\"}}]}}]}\n\n",
                "data: {\"usage\":{\"prompt_tokens\":10000,\"completion_tokens\":1000,\"total_tokens\":11000}}\n\n",
                "data: [DONE]\n\n"
            );
            s1.write_all(sse1.as_bytes()).await.unwrap();
            drop(s1);

            let (mut s2, _) = listener.accept().await.unwrap();
            let _ = s2.read(&mut buf).await.unwrap();
            let sse2 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"done\"}}]}\n\n",
                "data: {\"usage\":{\"prompt_tokens\":12000,\"completion_tokens\":500,\"total_tokens\":12500}}\n\n",
                "data: [DONE]\n\n"
            );
            s2.write_all(sse2.as_bytes()).await.unwrap();
        });

        let mut usages = Vec::new();
        let result = run_turn(
            &Client::new(),
            TurnRequest {
                run_id: "run-usage".into(),
                providers: vec![ProviderConfig {
                    api: ProviderApi::OpenAiChat,
                    base_url: format!("http://{addr}/v1"),
                    api_key: "test-key".into(),
                    model: "gpt-test".into(),
                    max_tokens: Some(128),
                    reasoning_effort: Default::default(),
                    context_window: Some(32_768),
                }],
                messages: vec![Message::text(Role::User, "go")],
                tools: vec![ToolSpec {
                    name: "echo".into(),
                    description: "echo".into(),
                    parameters: json!({"type":"object"}),
                }],
            },
            &EchoTool,
            |event| {
                if let TurnEvent::Usage {
                    provider_index,
                    usage,
                    step_usage,
                    ..
                } = event
                {
                    usages.push((provider_index, usage.total_tokens, step_usage.total_tokens));
                }
                ready(Ok(()))
            },
            CancellationToken::new(),
        )
        .await
        .expect("turn succeeds");

        assert_eq!(result, "done");
        assert_eq!(usages, vec![(0, 11_000, 11_000), (0, 23_500, 12_500)]);
    }

    #[tokio::test]
    async fn stops_early_on_repeated_identical_tool_calls() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        tokio::spawn(async move {
            let mut buf = vec![0u8; 8192];
            for i in 0..8 {
                let Ok((mut s, _)) = listener.accept().await else {
                    break;
                };
                let _ = s.read(&mut buf).await;
                let sse = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n\
                     data: {{\"choices\":[{{\"delta\":{{\"tool_calls\":[{{\"index\":0,\"id\":\"call_{i}\",\"function\":{{\"name\":\"echo\",\"arguments\":\"{{\\\"k\\\":\\\"same\\\"}}\"}}}}]}}}}]}}\n\n\
                     data: [DONE]\n\n"
                );
                let _ = s.write_all(sse.as_bytes()).await;
            }
        });

        let mut tool_runs = 0usize;
        let err = run_turn(
            &Client::new(),
            TurnRequest {
                run_id: "run-repeat".into(),
                providers: vec![ProviderConfig {
                    api: ProviderApi::OpenAiChat,
                    base_url: format!("http://{addr}/v1"),
                    api_key: "test-key".into(),
                    model: "gpt-test".into(),
                    max_tokens: Some(128),
                    reasoning_effort: Default::default(),
                    context_window: None,
                }],
                messages: vec![Message::text(Role::User, "loop")],
                tools: vec![ToolSpec {
                    name: "echo".into(),
                    description: "echo".into(),
                    parameters: json!({"type":"object"}),
                }],
            },
            &EchoTool,
            |event| {
                if matches!(event, TurnEvent::ToolStart { .. }) {
                    tool_runs += 1;
                }
                ready(Ok(()))
            },
            CancellationToken::new(),
        )
        .await
        .expect_err("repeated tool loop must stop early");

        assert!(err.contains("repeated identical tool call without progress: echo"));
        assert_eq!(tool_runs, crate::repeat_guard::REPEAT_STOP_THRESHOLD);
    }

    #[tokio::test]
    async fn stops_immediately_on_429_quota_exhausted_without_retrying() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let attempts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let attempts_srv = attempts.clone();

        tokio::spawn(async move {
            let mut buf = vec![0u8; 4096];
            for _ in 0..3 {
                let Ok((mut s, _)) = listener.accept().await else {
                    break;
                };
                attempts_srv.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let _ = s.read(&mut buf).await;
                let resp = concat!(
                    "HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\nretry-after: 1\r\nconnection: close\r\n\r\n",
                    "{\"error\":{\"code\":\"insufficient_quota\",\"message\":\"You exceeded your current quota\"}}"
                );
                let _ = s.write_all(resp.as_bytes()).await;
            }
        });

        let err = run_turn(
            &Client::new(),
            TurnRequest {
                run_id: "run-quota".into(),
                providers: vec![ProviderConfig {
                    api: ProviderApi::OpenAiChat,
                    base_url: format!("http://{addr}/v1"),
                    api_key: "test-key".into(),
                    model: "gpt-test".into(),
                    max_tokens: Some(128),
                    reasoning_effort: Default::default(),
                    context_window: None,
                }],
                messages: vec![Message::text(Role::User, "hi")],
                tools: vec![],
            },
            &NoopTools,
            |_| ready(Ok(())),
            CancellationToken::new(),
        )
        .await
        .expect_err("quota exhausted must fail immediately");

        assert!(err.contains("quota exhausted"));
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn defers_tool_call_and_folds_pending_steer() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let steer = SteerQueue::default();
        let steer_srv = steer.clone();

        tokio::spawn(async move {
            let mut buf = vec![0u8; 8192];
            let (mut s1, _) = listener.accept().await.unwrap();
            let _ = s1.read(&mut buf).await.unwrap();
            // Queue a steering instruction before the tool call finishes streaming.
            steer_srv
                .push("skip tool and answer directly".into())
                .unwrap();
            let sse1 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_skip\",\"function\":{\"name\":\"echo\",\"arguments\":\"{}\"}}]}}]}\n\n",
                "data: [DONE]\n\n"
            );
            s1.write_all(sse1.as_bytes()).await.unwrap();
            drop(s1);

            let (mut s2, _) = listener.accept().await.unwrap();
            let n = s2.read(&mut buf).await.unwrap();
            let req2 = String::from_utf8_lossy(&buf[..n]);
            assert!(req2.contains("skip tool and answer directly"));
            assert!(req2.contains("Tool execution skipped"));
            let sse2 = concat!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"steered reply\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            s2.write_all(sse2.as_bytes()).await.unwrap();
        });

        let mut tool_runs = 0usize;
        let result = run_turn_with_steer(
            &Client::new(),
            TurnRequest {
                run_id: "run-steer".into(),
                providers: vec![ProviderConfig {
                    api: ProviderApi::OpenAiChat,
                    base_url: format!("http://{addr}/v1"),
                    api_key: "test-key".into(),
                    model: "gpt-test".into(),
                    max_tokens: Some(128),
                    reasoning_effort: Default::default(),
                    context_window: None,
                }],
                messages: vec![Message::text(Role::User, "initial request")],
                tools: vec![ToolSpec {
                    name: "echo".into(),
                    description: "echo".into(),
                    parameters: json!({"type":"object"}),
                }],
            },
            &EchoTool,
            |event| {
                if matches!(event, TurnEvent::ToolStart { .. }) {
                    tool_runs += 1;
                }
                ready(Ok(()))
            },
            CancellationToken::new(),
            Some(steer),
        )
        .await
        .expect("steered turn succeeds");

        assert_eq!(result, "steered reply");
        assert_eq!(tool_runs, 0);
    }
}
