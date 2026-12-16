# Model providers

**Provider contract · D2.** The desktop includes a [fixture](../internal/provider/fixture.go) and an [OpenAI-compatible adapter](../internal/provider/openai.go). The [saved provider path](../apps/desktop/provider_bridge.go) uses conservative defaults for custom models. See [ADR 0005](adr/0005-provider-contract.md) and the [research plan](../ROADMAP.md#research) for remaining qualification work.

## First launch

In an empty workspace, choose **配置模型服务** to add an OpenAI-compatible endpoint or reuse an existing service. The [provider form](../apps/desktop/src/features/providers/add-provider-form.tsx) clears the key if the destination changes. Test the connection to read the model list, or enter the model ID manually. **设为默认并开始对话** saves the workspace default and opens a new conversation. Only Send starts generation. **先体验离线演示** opens a conversation with the built-in fixture.

The [Go bridge](../apps/desktop/provider_bridge.go) retains the existing credential reference when only the name changes. Changing the endpoint, including its base path, requires an explicit key. The bridge allocates a fresh reference before switching destinations so requests already using the previous endpoint cannot read the new key. A reused provider ID also starts with a fresh reference.

Model discovery and generation stop before contacting the provider if the key cannot be read. Unlock the credential store or restore its availability and retry. A missing key requires entry in model settings.

## Model settings

In the desktop model panel select a saved provider and enter its exact model ID. Expand `模型能力` to review the input window, reserved output and tool support. `从服务读取` makes an authenticated, bounded request to the configured endpoint's `/models` path. It reads `context_length` or `context_window`, `max_output_tokens` and `capabilities.tool_calls` or `supported_parameters` when advertised. Review missing fields manually. This inspection leaves settings unchanged. **测试连接并获取模型** caches the models that explicitly advertise tool support. A saved model configuration always takes precedence over discovery, including an explicit choice to disable tools. The next successful catalog request replaces this cache. Replacing an endpoint clears it. Web permissions remain separate from model capabilities.

`保存模型设置` stores limits per provider and model in SQLite. The [adapter](../apps/desktop/model_settings.go) uses the same settings for subsequent interactive and scheduled requests. Changing the endpoint invalidates saved settings. Unknown models default to text with a 32,768-token window and 4,096 reserved output tokens. These defaults are estimates. A name alone never enables tools.

## Responsibilities

A **provider** stores a configured endpoint, display name and credential reference. A **model** identifies a specific offering on that endpoint. Resolve capabilities per provider and model. Store a revision with the run so later catalog changes do not reinterpret historical answers.

The Go adapter describes capabilities, estimates serialized input cost, translates requests, consumes provider streams and maps outcomes to [stable errors](errors.md). The run manager owns deadlines, persistence, retries, cancellation and tool dispatch. Credentials are resolved in Go immediately before use.

| Capability                | UI behavior                        | Adapter requirement                                                                                      |
| ------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Streaming                 | Show partial text when supported   | Deliver ordered text changes. A supported non-streaming model may return one final text block.           |
| Tool calls                | Offer eligible tools               | Assemble fragments by call ID. Emit a complete proposal for validation. Never execute it in the adapter. |
| Vision                    | Enable supported image input       | Check accepted media types, count and size before upload                                                 |
| Reasoning controls        | Offer only supported settings      | Translate allowed values. Keep hidden reasoning out of messages and diagnostics.                         |
| Structured output         | Enable compatible formats          | Validate the requested format and returned structure                                                     |
| Context and output limits | Show available capacity            | Provide positive limits and a counting method to the [context builder](context.md)                       |
| Usage reporting           | Label reported or estimated totals | Keep unknown values absent. Deduplicate cumulative usage events.                                         |
| Cancellation              | Keep Stop available                | Honor local cancellation and disclose whether remote cancellation was confirmed                          |

Treat unknown optional capabilities as unavailable. Reject incompatible input with `UNSUPPORTED_CAPABILITY` before sending. Never silently remove an attachment, drop a requested tool, switch endpoints or change the model. The frontend uses the same capability snapshot for controls. Go validates again at dispatch.

## One provider request

1. Accept a bounded request with an opaque request ID, exact model, turn history, eligible tool schemas and generation settings. A run can make several such requests.
2. Normalize provider fragments to text deltas, complete tool proposals, usage updates and one request outcome. Treat an incomplete stream as an error unless the adapter can establish successful completion.
3. The engine decides whether a tool result needs another model call. A provider stop reason can end one request without ending the run. Only the manager commits run events and assigns durable sequence numbers.
4. Respect cancellation even when the upstream cannot confirm it. Discard late callbacks and preserve the last committed text. An unknown external outcome requires explicit review before replay.

## Adapter qualification

Use a local fixture to split text across frames, interleave two tool calls, repeat cumulative usage, omit usage, delay a response, close mid-stream and send a late chunk after cancellation. Confirm one terminal outcome per request, no tool execution from partial arguments, stable [timings](observability.md) and redacted errors. Compare package size and latency before adding an SDK or optional worker.
