# ADR 0029. Local model directory and reviewable presets

Status: Adopted

Date: 2026-12-18

## Context

Model setup currently combines a provider endpoint, a manually entered model ID and optional capability settings. This makes the common path harder to discover and causes every client to repeat provider metadata requests. Provider responses can also change independently of a saved model choice.

Kipivo needs a simpler model picker while preserving the Go trust boundary. Model metadata must be useful offline, must not contain credentials or raw provider responses, and must not turn a model name into permission to execute tools.

## Decision

Use two sources with an explicit precedence order.

1. `internal/provider/model_presets.toml` contains reviewable, non-secret defaults for well-known model IDs. Presets can describe context, output, vision, reasoning, structured output and token counting. They never grant tool access.
2. SQLite `model_catalog` stores a normalized, bounded snapshot returned by an authenticated provider `/models` request. The snapshot contains only display metadata and capability flags. Replacing the endpoint or credential reference deletes the snapshot in the same database boundary.
3. Explicit per-provider and per-model settings remain authoritative over both sources. Go resolves the final capability set immediately before a run and rechecks permissions at dispatch.
4. The desktop reads the local snapshot first. An explicit refresh performs the bounded provider request, replaces the snapshot atomically and updates the picker. Manual model entry remains available for providers without discovery support.

The generated desktop bridge exposes the read-only catalog operation. The frontend renders the snapshot and does not grant capabilities or dispatch provider operations.

## Consequences

The first model selection is searchable and works from cached metadata after the provider is unavailable. Catalog data is local and profile-scoped. Provider changes invalidate stale metadata without requiring a second cleanup job. New model defaults are a small TOML change and do not require a schema migration.

Unknown models remain conservative text models. A remote catalog may confirm tool support, while a preset alone cannot. Raw provider payloads, API keys and endpoint secrets are never persisted in the catalog.

## Verification

The migration, credential invalidation, preset parsing, capability precedence and generated bridge are covered by Go tests. Native development startup is the first acceptance path. Repository checks remain the release gate.
