# ADR-0004: Host-owned automatic writes and an explicit web-search boundary

- Status: Implemented for desktop writes. [ADR-0005](./0005-database-backed-provider-credentials-and-web-search.md) defines the implemented search routes.
- Date: 2026-12-26

[ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md) describes the current Rust loop and host callbacks. The worker and provider details below record the original design. The standalone CLI uses separate SQLite undo receipts.

## Context

The built-in agent can be granted workspace write access. Previously the worker performed the final rename itself and sent the Go Host only a change-count event. That left the Host without an expected-content check, a per-turn audit record or a safe undo operation.

DeepSeek also exposes two different web capabilities. Its server-side `deepseek_web_search` and `deepseek_read_url` tools are special provider protocol blocks. The standalone Search API is a regular HTTP API with structured results and citations.

## Decision

Automatic file writes remain initiated by the worker, but the Go Host owns the effect. The worker sends a relative path, whether the file existed, a SHA-256 hash of the content it read, base64 UTF-8 text and optional line-count IDs. The Host rechecks the pinned project, rejects links and non-regular files, verifies the expected hash, writes an fsynced temporary file and atomically renames it. An external edit between checks returns a conflict and never overwrites the newer content.

Successful writes are grouped by foreground turn. The Host stores only the latest completed batch in memory. The public summary contains paths, created or modified state and line counts. Undo is available once for that batch while every current file still matches its post-write hash. A project switch, desktop reset or restart clears the snapshot. Failed or stale undo requests leave files untouched when a conflict is detected before the target operation.

The Rust helper remains read-only for Git and native parsing. Go continues to own grants, approvals, revision checks and all automatic write effects. This preserves the no-CGo boundary.

DeepSeek server-side Web Tools are not added to the generic pi-ai tool list yet. They require `deepseek-flash`, the model decides when to search, `tool_choice` cannot force those tools, and multi-round continuation must retain provider-specific server-tool blocks and signatures. The current OpenAI-compatible adapter does not expose that protocol as a first-class type. A future integration should use a provider-specific adapter or the standalone Search API behind an explicit, host-controlled `web_search` capability. It must bound query and result sizes, keep keys outside worker frames and return title, URL, snippet and citation metadata only.

## Consequences

- Automatic writes have a single native authority and an explicit conflict result.
- The latest write batch is inspectable in the Changes panel and can be undone safely in the same session.
- Undo is intentionally memory-only until a persistence format and crash-recovery policy are designed.
- The desktop subsequently added the standalone Search API behind the host callback. See [search routing](../desktop/agent-runtime.md#deepseek-web-search).
