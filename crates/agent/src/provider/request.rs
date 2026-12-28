//! Convert the shared message and tool types to the four provider wire formats.
use crate::masking::SecretVault;
use crate::types::{
    ContentPart, Message, ProviderApi, ProviderConfig, ReasoningEffort, Role, ToolSpec,
};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};

pub(super) fn build(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
    vault: &mut SecretVault,
) -> RequestBuilder {
    let messages = mask_messages(messages, vault);
    let build = match config.api {
        ProviderApi::OpenAiChat => openai_chat,
        ProviderApi::OpenAiResponses => openai_responses,
        ProviderApi::AnthropicMessages => anthropic,
        ProviderApi::GoogleGemini => gemini,
    };
    build(http, config, &messages, tools)
}

fn mask_messages(messages: &[Message], vault: &mut SecretVault) -> Vec<Message> {
    messages
        .iter()
        .map(|msg| {
            let content = msg
                .content
                .iter()
                .map(|part| match part {
                    ContentPart::Text { text } => ContentPart::Text {
                        text: vault.mask_text(text),
                    },
                    ContentPart::Thinking {
                        thinking,
                        signature,
                    } => ContentPart::Thinking {
                        thinking: vault.mask_text(thinking),
                        signature: signature.clone(),
                    },
                    ContentPart::ToolCall {
                        id,
                        name,
                        arguments,
                    } => ContentPart::ToolCall {
                        id: id.clone(),
                        name: name.clone(),
                        arguments: vault.mask_json(arguments),
                    },
                })
                .collect();
            Message {
                role: msg.role,
                content,
                tool_call_id: msg.tool_call_id.clone(),
                tool_name: msg.tool_name.clone(),
                is_error: msg.is_error,
                usage: msg.usage,
            }
        })
        .collect()
}

fn trim_base(base_url: &str) -> &str {
    base_url.trim_end_matches('/')
}

fn deepseek(config: &ProviderConfig) -> bool {
    reqwest::Url::parse(&config.base_url).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("api.deepseek.com")
            && url.port().is_none()
    })
}

fn openai_chat(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
) -> RequestBuilder {
    let is_deepseek = deepseek(config);
    let thinking = config.reasoning_effort != ReasoningEffort::Off;
    let mut wire_messages = Vec::with_capacity(messages.len());
    for msg in messages {
        match msg.role {
            Role::System => wire_messages.push(json!({
                "role": "system",
                "content": msg.joined_text(),
            })),
            Role::User => wire_messages.push(json!({
                "role": "user",
                "content": msg.joined_text(),
            })),
            Role::Assistant => {
                let calls: Vec<Value> = msg
                    .tool_calls()
                    .into_iter()
                    .map(|c| {
                        json!({
                            "id": c.id,
                            "type": "function",
                            "function": {
                                "name": c.name,
                                "arguments": c.arguments.to_string(),
                            }
                        })
                    })
                    .collect();
                let mut obj = json!({
                    "role": "assistant",
                    "content": msg.joined_text(),
                });
                if is_deepseek && thinking && !tools.is_empty() {
                    let mut continuation = String::new();
                    for part in &msg.content {
                        if let ContentPart::Thinking { thinking, .. } = part {
                            continuation.push_str(thinking);
                        }
                    }
                    obj["reasoning_content"] = Value::String(continuation);
                }
                if !calls.is_empty() {
                    obj["tool_calls"] = Value::Array(calls);
                }
                wire_messages.push(obj);
            }
            Role::Tool => wire_messages.push(json!({
                "role": "tool",
                "tool_call_id": msg.tool_call_id.as_deref().unwrap_or(""),
                "content": msg.joined_text(),
            })),
        }
    }

    let mut body = json!({
        "model": config.model,
        "messages": wire_messages,
        "stream": true,
        "stream_options": { "include_usage": true },
    });
    if is_deepseek {
        body["thinking"] = json!({"type": if thinking { "enabled" } else { "disabled" }});
    }
    if thinking {
        body["reasoning_effort"] = json!(config.reasoning_effort);
    }
    if let Some(max_tokens) = config.max_tokens {
        body["max_tokens"] = json!(max_tokens);
    }
    if !tools.is_empty() {
        body["tools"] = Value::Array(
            tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters,
                        }
                    })
                })
                .collect(),
        );
    }

    let url = format!("{}/chat/completions", trim_base(&config.base_url));
    http.post(url).bearer_auth(&config.api_key).json(&body)
}

fn openai_responses(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
) -> RequestBuilder {
    let mut input = Vec::new();
    let mut instructions = String::new();
    for msg in messages {
        match msg.role {
            Role::System => {
                if !instructions.is_empty() {
                    instructions.push('\n');
                }
                instructions.push_str(&msg.joined_text());
            }
            Role::User => input.push(json!({
                "role": "user",
                "content": msg.joined_text(),
            })),
            Role::Assistant => {
                let text = msg.joined_text();
                if !text.is_empty() {
                    input.push(json!({ "role": "assistant", "content": text }));
                }
                for c in msg.tool_calls() {
                    input.push(json!({
                        "type": "function_call",
                        "call_id": c.id,
                        "name": c.name,
                        "arguments": c.arguments.to_string(),
                    }));
                }
            }
            Role::Tool => input.push(json!({
                "type": "function_call_output",
                "call_id": msg.tool_call_id.as_deref().unwrap_or(""),
                "output": msg.joined_text(),
            })),
        }
    }

    let mut body = json!({
        "model": config.model,
        "input": input,
        "stream": true,
    });
    if config.reasoning_effort != ReasoningEffort::Off {
        body["reasoning"] = json!({"effort": config.reasoning_effort});
    } else if deepseek(config) {
        body["reasoning"] = json!({"effort": "none"});
    }
    if !instructions.is_empty() {
        body["instructions"] = json!(instructions);
    }
    if let Some(max_tokens) = config.max_tokens {
        body["max_output_tokens"] = json!(max_tokens);
    }
    if !tools.is_empty() {
        body["tools"] = Value::Array(
            tools
                .iter()
                .map(|t| {
                    json!({
                        "type": "function",
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters,
                    })
                })
                .collect(),
        );
    }

    let url = format!("{}/responses", trim_base(&config.base_url));
    http.post(url).bearer_auth(&config.api_key).json(&body)
}

fn anthropic(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
) -> RequestBuilder {
    let mut system = String::new();
    let mut wire_messages = Vec::new();
    for msg in messages {
        match msg.role {
            Role::System => {
                if !system.is_empty() {
                    system.push('\n');
                }
                system.push_str(&msg.joined_text());
            }
            Role::User => wire_messages.push(json!({
                "role": "user",
                "content": msg.joined_text(),
            })),
            Role::Assistant => {
                let mut blocks = Vec::new();
                for part in &msg.content {
                    match part {
                        ContentPart::Text { text } if !text.is_empty() => {
                            blocks.push(json!({ "type": "text", "text": text }));
                        }
                        ContentPart::ToolCall {
                            id,
                            name,
                            arguments,
                        } => {
                            blocks.push(json!({
                                "type": "tool_use",
                                "id": id,
                                "name": name,
                                "input": arguments,
                            }));
                        }
                        _ => {}
                    }
                }
                wire_messages.push(json!({ "role": "assistant", "content": blocks }));
            }
            Role::Tool => wire_messages.push(json!({
                "role": "user",
                "content": [{
                    "type": "tool_result",
                    "tool_use_id": msg.tool_call_id.as_deref().unwrap_or(""),
                    "content": msg.joined_text(),
                    "is_error": msg.is_error,
                }],
            })),
        }
    }

    let mut body = json!({
        "model": config.model,
        "max_tokens": config.max_tokens.unwrap_or(4096),
        "messages": wire_messages,
        "stream": true,
    });
    if !system.is_empty() {
        body["system"] = json!(system);
    }
    if !tools.is_empty() {
        body["tools"] = Value::Array(
            tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.parameters,
                    })
                })
                .collect(),
        );
    }

    let url = format!("{}/messages", trim_base(&config.base_url));
    http.post(url)
        .header("x-api-key", &config.api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
}

fn gemini(
    http: &Client,
    config: &ProviderConfig,
    messages: &[Message],
    tools: &[ToolSpec],
) -> RequestBuilder {
    let mut system = String::new();
    let mut contents = Vec::new();
    for msg in messages {
        match msg.role {
            Role::System => {
                if !system.is_empty() {
                    system.push('\n');
                }
                system.push_str(&msg.joined_text());
            }
            Role::User => contents.push(json!({
                "role": "user",
                "parts": [{ "text": msg.joined_text() }],
            })),
            Role::Assistant => {
                let mut parts = Vec::new();
                for p in &msg.content {
                    match p {
                        ContentPart::Text { text } if !text.is_empty() => {
                            parts.push(json!({ "text": text }));
                        }
                        ContentPart::ToolCall {
                            name, arguments, ..
                        } => {
                            parts.push(json!({
                                "functionCall": { "name": name, "args": arguments }
                            }));
                        }
                        _ => {}
                    }
                }
                contents.push(json!({ "role": "model", "parts": parts }));
            }
            Role::Tool => contents.push(json!({
                "role": "user",
                "parts": [{
                    "functionResponse": {
                        "name": msg.tool_name.as_deref().unwrap_or("tool"),
                        "response": { "result": msg.joined_text() },
                    }
                }],
            })),
        }
    }

    let mut body = json!({ "contents": contents });
    if !system.is_empty() {
        body["systemInstruction"] = json!({ "parts": [{ "text": system }] });
    }
    if !tools.is_empty() {
        body["tools"] = json!([{
            "functionDeclarations": tools.iter().map(|t| json!({
                "name": t.name,
                "description": t.description,
                "parameters": t.parameters,
            })).collect::<Vec<_>>()
        }]);
    }

    if let Some(max_tokens) = config.max_tokens {
        body["generationConfig"] = json!({ "maxOutputTokens": max_tokens });
    }
    let url = format!(
        "{}/models/{}:streamGenerateContent?alt=sse",
        trim_base(&config.base_url),
        config.model
    );
    http.post(url)
        .header("x-goog-api-key", &config.api_key)
        .json(&body)
}
