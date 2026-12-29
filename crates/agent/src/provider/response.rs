//! Decode provider-specific deltas into one bounded assistant message.
use std::collections::{BTreeMap, HashSet};

use serde_json::Value;

use super::{MAX_REPLY_BYTES, failure_kind};
use crate::masking::SecretVault;
use crate::runaway::RunawayDetector;
use crate::types::{ContentPart, Message, ProviderApi, Role, Usage};

const MAX_TOOL_BYTES: usize = MAX_REPLY_BYTES + 64 * 1024;
const MAX_TOOL_CALLS: usize = 32;

#[derive(Default)]
struct PendingCall {
    id: String,
    name: String,
    arguments: String,
    runaway: RunawayDetector,
}

impl PendingCall {
    fn push_arguments(&mut self, delta: &str) -> Result<(), String> {
        if delta.is_empty() {
            return Ok(());
        }
        self.arguments.push_str(delta);
        if self.runaway.push(delta).is_some() {
            let tool = if self.name.is_empty() {
                "tool"
            } else {
                self.name.as_str()
            };
            return Err(format!("runaway repeating tool arguments for {tool}"));
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Frame {
    pub text: String,
    pub thinking: String,
    pub done: bool,
}

#[derive(Default)]
pub(super) struct Completion {
    text: String,
    thinking: String,
    calls: BTreeMap<usize, PendingCall>,
    usage: Usage,
    pub finished: bool,
}

impl Completion {
    pub fn parse(&mut self, api: ProviderApi, event: &str, data: &str) -> Result<Frame, String> {
        let mut frame = Frame::default();
        if api == ProviderApi::OpenAiChat && data.trim() == "[DONE]" {
            self.finished = true;
            frame.done = true;
            return Ok(frame);
        }
        let v: Value = serde_json::from_str(data).map_err(|_| "invalid provider event")?;
        let kind = v["type"].as_str().unwrap_or(event);
        if !v["error"].is_null()
            || matches!(kind, "error" | "response.failed" | "response.incomplete")
            || matches!(
                v["response"]["status"].as_str(),
                Some("failed" | "incomplete")
            )
        {
            return Err(failure_kind(data).into());
        }
        match api {
            ProviderApi::OpenAiChat => self.chat(&v, &mut frame)?,
            ProviderApi::OpenAiResponses => self.responses(kind, &v, &mut frame)?,
            ProviderApi::AnthropicMessages => self.anthropic(kind, &v, &mut frame)?,
            ProviderApi::GoogleGemini => self.gemini(&v, &mut frame)?,
        }
        if self.tool_bytes() > MAX_TOOL_BYTES {
            return Err("provider tool arguments exceed size limit".into());
        }
        self.finished |= frame.done;
        Ok(frame)
    }

    fn tool_bytes(&self) -> usize {
        self.calls
            .values()
            .map(|c| c.id.len() + c.name.len() + c.arguments.len())
            .sum()
    }

    fn call(&mut self, index: usize) -> Result<&mut PendingCall, String> {
        if self.calls.len() >= MAX_TOOL_CALLS && !self.calls.contains_key(&index) {
            return Err("too many tool calls in one response".into());
        }
        Ok(self.calls.entry(index).or_default())
    }

    fn usage(&mut self, u: &Value, input: &str, output: &str, total: &str) {
        let usage = &mut self.usage;
        usage.input_tokens = u[input].as_u64().unwrap_or(usage.input_tokens);
        usage.output_tokens = u[output].as_u64().unwrap_or(usage.output_tokens);
        usage.total_tokens = u[total]
            .as_u64()
            .unwrap_or_else(|| usage.input_tokens.saturating_add(usage.output_tokens));
    }

    fn chat(&mut self, v: &Value, frame: &mut Frame) -> Result<(), String> {
        if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
            self.usage(u, "prompt_tokens", "completion_tokens", "total_tokens");
        }
        let choice = &v["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            if !matches!(reason, "stop" | "tool_calls" | "function_call") {
                return Err("provider returned an incomplete response".into());
            }
            // Some compatible endpoints omit [DONE]. Keep reading for the usage-only frame.
            self.finished = true;
        }
        let delta = &choice["delta"];
        frame.text = string(&delta["content"]);
        frame.thinking = delta["reasoning_content"]
            .as_str()
            .or_else(|| delta["reasoning"].as_str())
            .unwrap_or_default()
            .to_owned();
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            let entry = self.call(index(call))?;
            entry.id.push_str(call["id"].as_str().unwrap_or_default());
            entry
                .name
                .push_str(call["function"]["name"].as_str().unwrap_or_default());
            entry.push_arguments(call["function"]["arguments"].as_str().unwrap_or_default())?;
        }
        Ok(())
    }

    fn responses(&mut self, kind: &str, v: &Value, frame: &mut Frame) -> Result<(), String> {
        match kind {
            "response.output_text.delta" => frame.text = string(&v["delta"]),
            "response.output_item.done" if v["item"]["type"] == "function_call" => {
                let item = &v["item"];
                let entry = self.call(self.calls.len())?;
                entry.id = item["call_id"]
                    .as_str()
                    .or_else(|| item["id"].as_str())
                    .unwrap_or_default()
                    .to_owned();
                entry.name = string(&item["name"]);
                entry.arguments = string(&item["arguments"]);
            }
            "response.completed" => {
                self.usage(
                    &v["response"]["usage"],
                    "input_tokens",
                    "output_tokens",
                    "total_tokens",
                );
                frame.done = true;
            }
            _ => {}
        }
        Ok(())
    }

    fn anthropic(&mut self, kind: &str, v: &Value, frame: &mut Frame) -> Result<(), String> {
        let block = &v["content_block"];
        let delta = &v["delta"];
        match kind {
            "message_start" => self.usage(
                &v["message"]["usage"],
                "input_tokens",
                "output_tokens",
                "total_tokens",
            ),
            "content_block_start" if block["type"] == "tool_use" => {
                let call = self.call(index(v))?;
                call.id = string(&block["id"]);
                call.name = string(&block["name"]);
                if let Some(input) = block["input"].as_object().filter(|o| !o.is_empty()) {
                    call.arguments = Value::Object(input.clone()).to_string();
                }
            }
            "content_block_delta" => match delta["type"].as_str() {
                Some("text_delta") => frame.text = string(&delta["text"]),
                Some("thinking_delta") => frame.thinking = string(&delta["thinking"]),
                Some("input_json_delta") => {
                    let call = self
                        .calls
                        .get_mut(&index(v))
                        .ok_or("unexpected tool arguments")?;
                    call.push_arguments(
                        delta["partial_json"]
                            .as_str()
                            .ok_or("invalid tool arguments")?,
                    )?;
                }
                _ => {}
            },
            "message_delta" => {
                if matches!(
                    delta["stop_reason"].as_str(),
                    Some("max_tokens" | "model_context_window_exceeded")
                ) {
                    return Err("provider returned an incomplete response".into());
                }
                self.usage(&v["usage"], "input_tokens", "output_tokens", "total_tokens");
            }
            "message_stop" => {
                for call in self.calls.values_mut().filter(|c| c.arguments.is_empty()) {
                    call.arguments = "{}".into();
                }
                frame.done = true;
            }
            _ => {}
        }
        Ok(())
    }

    fn gemini(&mut self, v: &Value, frame: &mut Frame) -> Result<(), String> {
        if !v["promptFeedback"]["blockReason"].is_null() {
            return Err("provider blocked prompt".into());
        }
        if let Some(u) = v.get("usageMetadata") {
            self.usage(
                u,
                "promptTokenCount",
                "candidatesTokenCount",
                "totalTokenCount",
            );
        }
        let candidate = &v["candidates"][0];
        for part in candidate["content"]["parts"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(text) = part["text"].as_str() {
                if part["thought"] == true {
                    frame.thinking.push_str(text);
                } else {
                    frame.text.push_str(text);
                }
            }
            if let Some(fc) = part.get("functionCall") {
                let next = self.calls.len();
                let entry = self.call(next)?;
                entry.id = format!("gemini_call_{}", next + 1);
                entry.name = string(&fc["name"]);
                entry.arguments = fc
                    .get("args")
                    .map(Value::to_string)
                    .unwrap_or_else(|| "{}".into());
            }
        }
        if let Some(reason) = candidate["finishReason"].as_str() {
            if reason != "STOP" {
                return Err("provider returned an incomplete response".into());
            }
            frame.done = true;
        }
        Ok(())
    }

    pub fn push_text(&mut self, text: &str) -> Result<(), String> {
        if self.text.len() + text.len() > MAX_REPLY_BYTES {
            return Err("provider text exceeds 2 MiB limit".into());
        }
        self.text.push_str(text);
        Ok(())
    }

    pub fn push_thinking(&mut self, text: &str) -> Result<(), String> {
        if self.thinking.len() + text.len() > MAX_REPLY_BYTES {
            return Err("provider reasoning exceeds 2 MiB limit".into());
        }
        self.thinking.push_str(text);
        Ok(())
    }

    pub fn into_message(self, vault: &SecretVault) -> Result<Message, String> {
        if self.text.trim().is_empty() && self.calls.is_empty() {
            return Err("provider returned an empty response".into());
        }
        let mut extra = MAX_TOOL_BYTES
            .checked_sub(self.tool_bytes())
            .ok_or("provider tool arguments exceed size limit")?;
        let mut ids = HashSet::new();
        let mut content = Vec::new();
        if !self.thinking.is_empty() {
            content.push(ContentPart::Thinking {
                thinking: self.thinking,
                signature: None,
            });
        }
        if !self.text.is_empty() {
            content.push(ContentPart::Text { text: self.text });
        }
        for (idx, call) in self.calls.into_values().enumerate() {
            let mut args: Value =
                serde_json::from_str(&call.arguments).map_err(|_| "invalid tool arguments")?;
            if !args.is_object() || call.name.trim().is_empty() {
                return Err("invalid provider tool call".into());
            }
            let id = if call.id.is_empty() {
                format!("call_{}", idx + 1)
            } else {
                call.id
            };
            if !ids.insert(id.clone()) {
                return Err("duplicate provider tool call ID".into());
            }
            // A public lookup is an outbound request. A masked project value
            // must never be expanded into its query.
            if call.name == "web_search" {
                if let Some(query) = args["query"].as_str()
                    && (query.contains(crate::masking::SECRET_PLACEHOLDER_PREFIX)
                        || SecretVault::new().mask_text(query) != query)
                {
                    return Err("web search query contains private data".into());
                }
            } else {
                vault.unmask_json(&mut args, &mut extra)?;
            }
            content.push(ContentPart::ToolCall {
                id,
                name: call.name,
                arguments: args,
            });
        }
        Ok(Message {
            role: Role::Assistant,
            content,
            tool_call_id: None,
            tool_name: None,
            is_error: false,
            usage: self.usage,
        })
    }
}

fn index(value: &Value) -> usize {
    value["index"].as_u64().unwrap_or_default() as usize
}

fn string(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}
