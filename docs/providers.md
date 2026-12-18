# Model providers

**Provider contract · D2.** The desktop includes a [fixture](../internal/provider/fixture.go) and an [OpenAI-compatible adapter](../internal/provider/openai.go). The [saved provider path](../apps/desktop/provider_bridge.go) uses conservative defaults for custom models. See [ADR 0005](adr/0005-provider-contract.md) and the [research plan](../ROADMAP.md#research) for remaining qualification work.

## First launch

In an empty workspace, choose **配置模型服务** to add an OpenAI-compatible endpoint or reuse an existing service. The [provider form](../apps/desktop/src/features/providers/add-provider-form.tsx) clears the key if the destination changes. Test the connection to read the model list, or enter the model ID manually. **设为默认并开始对话** saves the workspace default and opens a new conversation. Only Send starts generation. **先体验离线演示** opens a conversation with the built-in fixture.

The [Go bridge](../apps/desktop/provider_bridge.go) retains the existing credential reference when only the name changes. Changing the endpoint, including its base path, requires an explicit key. The [credential update](../internal/provider/rotation.go) stages every replacement under a fresh reference, even at the same endpoint. A failed metadata write leaves the active key intact. Successful publication retires the old reference and invalidates cached discovery tied to it. A reused provider ID also starts with a fresh reference. [Startup and live changes](../internal/provider/configured.go) apply the same saved model settings.

Model discovery and generation stop before contacting the provider if the key cannot be read. Unlock the credential store or restore its availability and retry. A missing key requires entry in model settings. The picker reads the normalized local catalog before making a network request, so previously discovered models remain available while offline.

## Model settings

In the desktop model panel select a saved provider and enter its exact model ID. Expand `模型能力` to review the context window, optional output limit and tool support. `从服务读取` makes an authenticated, bounded request to the configured endpoint's `/models` path. It reads `context_length` or `context_window`, `max_output_tokens` and `capabilities.tool_calls` or `supported_parameters` when advertised. Review missing fields manually. This inspection leaves settings unchanged. **测试连接并获取模型** caches the models that explicitly advertise tool support. A saved model configuration always takes precedence over discovery, including an explicit choice to disable tools. The next successful catalog request replaces this cache. Replacing an endpoint clears it. Web permissions remain separate from model capabilities.

Leave `最大输出` empty for automatic output. Ordinary OpenAI-compatible requests then omit `max_tokens` and the provider chooses its own limit. The advertised maximum is a hint. Reading metadata leaves the entered limit unchanged. To enforce a cap, enter a positive integer. Choose `恢复自动` and save to clear it. Reasoning tokens can consume part or all of the allowance. An explicit [task budget](task-execution.md#budget-and-capacity) can further limit individual requests.

`保存模型设置` stores the choice per provider and model in SQLite. The [adapter](../internal/provider/configured.go) applies it to subsequent interactive and scheduled requests. Changing the endpoint invalidates saved settings. Reviewable defaults for common models live in [`model_presets.toml`](../internal/provider/model_presets.toml), while authenticated discovery is cached in the local model catalog. Unknown models default to text with an estimated 32,768-token window. A name alone never enables tools. Local [context planning](context.md#budget) still reserves space for an answer.

Select **工具未启用** in the composer to inspect tool support. An [output limit](errors.md#retry-semantics) notice also opens the selected model's settings. Opening the settings sends no model request. Closing the panel cancels pending discovery and inspection requests.

The optional [live recovery test](../apps/cli/pi_output_limit_test.go) uses the [model test environment](../README.md#pi-skills-plugins-and-background-tasks) and a temporary workspace. Run `bun run build:pi`, then `bun --env-file=.env run go test -tags=model_live -count=1 -run '^TestLiveOutputLimitRecovery$' ./apps/cli`. It makes three billable calls. It checks a manual length stop, automatic recovery without the failed prompt, a bounded turn and provider-reported usage.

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
| Context and output limits | Show available capacity            | Provide a context window, optional cap and counting method to the [context builder](context.md)          |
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
