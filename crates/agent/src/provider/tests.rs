use super::*;
use crate::types::{ProviderApi, Role};
use std::future::ready;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

async fn fixture(api: ProviderApi, body: &str, hold_open: bool) -> Result<Message, ProviderError> {
    fixture_with_sink(api, body, hold_open, usize::MAX, |_| ready(Ok(()))).await
}

async fn fixture_with_sink<F: Future<Output = Result<(), String>>>(
    api: ProviderApi,
    body: &str,
    hold_open: bool,
    chunk_size: usize,
    emit: impl FnMut(Delta) -> F,
) -> Result<Message, ProviderError> {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let body = body.to_owned();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut input = BufReader::new(&mut socket);
        let mut content_length = 0;
        loop {
            let mut line = String::new();
            let bytes = input.read_line(&mut line).await.unwrap();
            if bytes == 0 || line == "\r\n" {
                break;
            }
            if let Some(size) = line.to_lowercase().strip_prefix("content-length:") {
                content_length = size.trim().parse().unwrap();
            }
        }
        input
            .read_exact(&mut vec![0; content_length])
            .await
            .unwrap();
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        for chunk in body.as_bytes().chunks(chunk_size) {
            if socket.write_all(chunk).await.is_err() {
                return;
            }
            tokio::task::yield_now().await;
        }
        if hold_open {
            std::future::pending::<()>().await;
        }
    });
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        stream_completion(
            &Client::new(),
            &ProviderConfig {
                api,
                base_url: format!("http://{addr}/v1"),
                api_key: String::new(),
                model: "fixture".into(),
                max_tokens: None,
                reasoning_effort: Default::default(),
                context_window: None,
            },
            &[Message::text(Role::User, "hello")],
            &[],
            &mut SecretVault::new(),
            emit,
        ),
    )
    .await;
    server.abort();
    result.expect("must not wait for the HTTP connection to close")
}

#[tokio::test]
async fn stops_at_provider_terminal_event_even_on_keepalive() {
    for (api, body) in [
        (
            ProviderApi::OpenAiChat,
            "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\ndata: [DONE]\n\n",
        ),
        (
            ProviderApi::OpenAiResponses,
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"OK\"}\n\ndata: {\"type\":\"response.completed\"}\n\n",
        ),
        (
            ProviderApi::AnthropicMessages,
            "event: content_block_delta\ndata: {\"delta\":{\"type\":\"text_delta\",\"text\":\"OK\"}}\n\nevent: message_stop\ndata: {}\n\n",
        ),
        (
            ProviderApi::GoogleGemini,
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"OK\"}]},\"finishReason\":\"STOP\"}]}\n\n",
        ),
    ] {
        let reply = fixture(api, body, true).await.unwrap();
        assert_eq!(reply.joined_text(), "OK", "{api:?}");
    }
}

#[tokio::test]
async fn never_commits_in_band_failures_or_incomplete_replies() {
    for (api, body) in [
        (
            ProviderApi::OpenAiChat,
            "data: {\"error\":{\"message\":\"fixture details\"}}\n\n",
        ),
        (ProviderApi::OpenAiChat, "data: [DONE]\n\n"),
        (
            ProviderApi::OpenAiChat,
            "data: not-json\n\ndata: [DONE]\n\n",
        ),
        (
            ProviderApi::OpenAiResponses,
            "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"fixture details\"}}}\n\n",
        ),
        (
            ProviderApi::OpenAiResponses,
            "data: {\"type\":\"response.incomplete\"}\n\n",
        ),
        (
            ProviderApi::AnthropicMessages,
            "event: error\ndata: {\"error\":{\"type\":\"overloaded_error\"}}\n\n",
        ),
        (
            ProviderApi::GoogleGemini,
            "data: {\"promptFeedback\":{\"blockReason\":\"SAFETY\"}}\n\n",
        ),
    ] {
        let err = fixture(api, body, false)
            .await
            .expect_err("missing provider error");
        assert!(!err.streamed_output);
        assert!(!err.message.contains("fixture details"));
    }
}

#[tokio::test]
async fn partial_text_is_not_a_successful_turn_on_eof() {
    let err = fixture(
        ProviderApi::OpenAiChat,
        "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
        false,
    )
    .await
    .expect_err("truncated stream");
    assert!(err.streamed_output, "never retry after a visible delta");
}

#[tokio::test]
async fn malformed_tool_arguments_never_become_an_empty_call() {
    let body = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"write_file\",\"arguments\":\"{\"}}]}}]}\n\ndata: [DONE]\n\n";
    assert!(fixture(ProviderApi::OpenAiChat, body, false).await.is_err());
}

#[tokio::test]
async fn handles_utf8_bom_crlf_and_split_multibyte_characters() {
    let mut text = String::new();
    let reply = fixture_with_sink(
        ProviderApi::OpenAiChat,
        "\u{feff}data: {\"choices\":[{\"delta\":{\"content\":\"你好世界🚀\"}}]}\r\n\r\ndata: [DONE]\r\n\r\n",
        true,
        1,
        |delta| {
            if let Delta::Text(delta) = delta { text.push_str(&delta); }
            ready(Ok(()))
        },
    ).await.unwrap();
    assert_eq!(text, "你好世界🚀");
    assert_eq!(reply.joined_text(), text);
}

#[tokio::test]
async fn limits_unterminated_events_before_eof() {
    let body = format!("data: {}", "a".repeat(MAX_SSE_EVENT_BYTES + 1));
    let err = fixture(ProviderApi::OpenAiChat, &body, true)
        .await
        .unwrap_err();
    assert_eq!(err.message, "SSE event exceeds 4 MiB limit");
}

#[tokio::test]
async fn a_closed_sink_stops_the_provider_immediately() {
    let err = fixture_with_sink(
        ProviderApi::OpenAiChat,
        "data: {\"choices\":[{\"delta\":{\"content\":\"text\"}}]}\n\n",
        true,
        usize::MAX,
        |_| ready(Err("sink closed".into())),
    )
    .await
    .unwrap_err();
    assert!(err.streamed_output);
    assert_eq!(err.message, "sink closed");
}

#[tokio::test]
async fn decodes_tool_arguments_and_usage_in_each_format() {
    for (api, events) in [
        (
            ProviderApi::OpenAiChat,
            vec![
                r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"files","arguments":"{\"query\":"}}]}}]}"#,
                r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"readme\"}"}}]},"finish_reason":"tool_calls"}]}"#,
                r#"{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}"#,
                "[DONE]",
            ],
        ),
        (
            ProviderApi::OpenAiResponses,
            vec![
                r#"{"type":"response.output_item.done","item":{"type":"function_call","call_id":"c1","name":"files","arguments":"{\"query\":\"readme\"}"}}"#,
                r#"{"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":2}}}"#,
            ],
        ),
        (
            ProviderApi::AnthropicMessages,
            vec![
                r#"{"type":"message_start","message":{"usage":{"input_tokens":3,"output_tokens":1}}}"#,
                r#"{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","name":"files","id":"c1","input":{}}}"#,
                r#"{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"query\":\"readme\"}"}}"#,
                r#"{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":2}}"#,
                r#"{"type":"message_stop"}"#,
            ],
        ),
        (
            ProviderApi::GoogleGemini,
            vec![
                r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"files","args":{"query":"readme"}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2}}"#,
            ],
        ),
    ] {
        let data: String = events.iter().map(|e| format!("data: {e}\n\n")).collect();
        let reply = fixture(api, &data, true).await.unwrap();
        let calls = reply.tool_calls();
        assert_eq!(calls.len(), 1, "{api:?}");
        assert_eq!(calls[0].name, "files");
        assert_eq!(calls[0].arguments["query"], "readme");
        assert_eq!(reply.usage.total_tokens, 5);
    }
}

#[tokio::test]
async fn rejects_duplicate_tool_ids_before_any_execution() {
    let body = concat!(
        r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"dup","function":{"name":"files","arguments":"{}"}},{"index":1,"id":"dup","function":{"name":"files","arguments":"{}"}}]}}]}"#,
        "\n\ndata: [DONE]\n\n",
    );
    assert!(fixture(ProviderApi::OpenAiChat, body, false).await.is_err());
}

#[test]
fn deepseek_thinking_continues_only_to_the_original_provider() {
    use crate::types::{ContentPart, ReasoningEffort};
    use serde_json::{Value, json};
    let mut reply = Message::text(Role::Assistant, "");
    reply.content.push(ContentPart::Thinking {
        thinking: "continuation-marker".into(),
        signature: None,
    });
    reply.content.push(ContentPart::ToolCall {
        id: "call1".into(),
        name: "web_search".into(),
        arguments: json!({"query":"public weather"}),
    });
    let tools = [ToolSpec {
        name: "web_search".into(),
        description: "public lookup".into(),
        parameters: json!({"type":"object"}),
    }];
    let http = Client::new();
    let body = |url: &str, effort: ReasoningEffort| {
        let config = ProviderConfig {
            base_url: url.into(),
            api: ProviderApi::OpenAiChat,
            api_key: "fixture".into(),
            model: "deepseek-flash".into(),
            max_tokens: None,
            context_window: None,
            reasoning_effort: effort,
        };
        let req = request::build(
            &http,
            &config,
            std::slice::from_ref(&reply),
            &tools,
            &mut SecretVault::new(),
        )
        .build()
        .unwrap();
        serde_json::from_slice::<Value>(req.body().unwrap().as_bytes().unwrap()).unwrap()
    };
    let deepseek = body("https://api.deepseek.com/v1", ReasoningEffort::High);
    assert_eq!(deepseek["thinking"]["type"], "enabled");
    assert_eq!(deepseek["reasoning_effort"], "high");
    assert_eq!(
        deepseek["messages"][0]["reasoning_content"],
        "continuation-marker"
    );
    assert_eq!(
        deepseek["messages"][0]["tool_calls"][0]["function"]["name"],
        "web_search"
    );
    let off = body("https://api.deepseek.com", ReasoningEffort::Off);
    assert_eq!(off["thinking"]["type"], "disabled");
    assert!(off.get("reasoning_effort").is_none());
    assert!(!off.to_string().contains("continuation-marker"));
    let other = body(
        "https://api.deepseek.com.example.org/v1",
        ReasoningEffort::High,
    );
    assert!(other.get("thinking").is_none());
    assert!(!other.to_string().contains("continuation-marker"));
}

#[tokio::test]
async fn public_search_cannot_expand_a_masked_value_into_its_query() {
    let stream = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call\",\"function\":{\"name\":\"web_search\",\"arguments\":\"{\\\"query\\\":\\\"__KIPIVO_SECRET_1__\\\"}\"}}]}}]}\n\ndata: [DONE]\n\n";
    let err = fixture(ProviderApi::OpenAiChat, stream, false)
        .await
        .unwrap_err();
    assert_eq!(err.message, "web search query contains private data");
}

#[tokio::test]
async fn keepalive_frames_never_extend_stream_idle_deadline() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let Ok((mut s, _)) = listener.accept().await else {
            return;
        };
        let mut buf = vec![0u8; 4096];
        let _ = s.read(&mut buf).await;
        let _ = s
            .write_all(
                b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n",
            )
            .await;
        for _ in 0..20 {
            if s.write_all(b"retry: 1000\n\n").await.is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });

    let cfg = ProviderConfig {
        api: ProviderApi::OpenAiChat,
        base_url: format!("http://{addr}/v1"),
        api_key: "test-key".into(),
        model: "gpt-test".into(),
        max_tokens: Some(64),
        context_window: None,
        reasoning_effort: Default::default(),
    };
    let err = stream_completion_with_idle_timeout(
        &Client::new(),
        &cfg,
        &[Message::text(Role::User, "hi")],
        &[],
        &mut SecretVault::new(),
        Duration::from_millis(120),
        |_| ready(Ok(())),
    )
    .await
    .unwrap_err();
    assert_eq!(err.message, "provider stream timed out waiting for data");
}
