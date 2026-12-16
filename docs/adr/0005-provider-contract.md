# 0005 — Normalize model capabilities at the adapter boundary

**Adopted · D2.** The [adapter interface](../../internal/provider/provider.go) defines the boundary. The [native adapter extension](#native-provider-adapters) remains proposed.

## Context

Models offered by one endpoint can have different input limits, streaming behavior, tools and usage reporting. Provider-name checks in the composer and execution loop would make those differences hard to test consistently.

## Decision

An adapter exposes a versioned capability description per endpoint and model, estimates input cost and emits normalized request events. The UI should use that description to explain available actions. Go validates each request. The run manager retains cancellation, persistence and authorization. See the [provider contract](../providers.md).

## Alternatives and consequences

Passing raw vendor messages through the app reduces initial adapter code but couples stored history and UI behavior to one SDK. Requiring identical support across all models removes useful optional features. A small common contract with explicit optional capabilities needs fixture tests and careful treatment of unknown limits.

Start with a fake adapter and a single production integration. Require evidence from a second integration before generalizing vendor-specific options. Capture the selected model revision for historical inspection and revalidate current capabilities for a new run.

## Native provider adapters

**Proposed extension · 2026-12-16 · P1.** The [desktop registry](../../apps/desktop/provider_bridge.go) currently uses the offline fixture and an OpenAI-compatible adapter for saved endpoints. A user may want a model on a native protocol with different authentication, discovery, streaming or usage semantics.

1. Persist an explicit adapter kind with each provider. Keep existing providers on the compatible adapter. Never guess the protocol from a display name, hostname or model ID. Qualify one native integration first, such as Anthropic or Gemini, before expanding shared options.
2. Let each adapter own its wire format, credential presentation, optional discovery, counting and error translation. Keep manual model entry available. Apply [model settings](../providers.md#model-settings) within the selected adapter's supported capabilities. Reject unsupported requests before sending. Never silently switch endpoints or drop requested features.
3. Treat changing the protocol or endpoint as changing the destination. Require explicit credential binding and invalidate stale discovery and model overrides. Pin the adapter kind, destination and effective model revision for a call. Recheck that identity for [plan reuse](0011-plan-replay.md) so a matching model name cannot route old results to a different recipient.
4. Emit normalized deltas, complete tool proposals, usage and one terminal outcome. Go retains authorization, [dispatch limits](0024-resource-governance.md), cancellation and settlement. Disable implicit SDK retries. Distinguish cumulative counts, estimates and missing receipts under [ADR 0013](0013-usage-and-budgets.md).

Run the same [adapter fixtures](../providers.md#adapter-qualification) against the compatible and candidate adapters. Include fragmented tool arguments, omitted or repeated usage, throttling, late output after cancellation, credential replacement and interrupted streams. Require no extra calls on discovery, preview or reconnect beyond the explicitly requested inspection. Compare package size and first-text latency before adopting a new dependency.

## Revisit when

A second adapter cannot represent a needed feature without leaking vendor payloads, or the maintenance cost justifies an engine experiment under [ADR 0003](0003-run-ownership.md). Compare behavior, size and latency using the same fixtures.
