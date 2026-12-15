# 0005 — Normalize model capabilities at the adapter boundary

**Adopted · D2.** The [adapter interface](../../apps/desktop/internal/provider/provider.go) defines the boundary. [Model setup](../../ROADMAP.md#research) still needs verified tool capabilities.

## Context

Models offered by one endpoint can have different input limits, streaming behavior, tools and usage reporting. Provider-name checks in the composer and execution loop would make those differences hard to test consistently.

## Decision

An adapter exposes a versioned capability description per endpoint and model, estimates input cost and emits normalized request events. The UI should use that description to explain available actions. Go validates each request. The run manager retains cancellation, persistence and authorization. See the [provider contract](../providers.md).

## Alternatives and consequences

Passing raw vendor messages through the app reduces initial adapter code but couples stored history and UI behavior to one SDK. Requiring identical support across all models removes useful optional features. A small common contract with explicit optional capabilities needs fixture tests and careful treatment of unknown limits.

Start with a fake adapter and a single production integration. Require evidence from a second integration before generalizing vendor-specific options. Capture the selected model revision for historical inspection and revalidate current capabilities for a new run.

## Revisit when

A second adapter cannot represent a needed feature without leaking vendor payloads, or the maintenance cost justifies an engine experiment under [ADR 0003](0003-run-ownership.md). Compare behavior, size and latency using the same fixtures.
