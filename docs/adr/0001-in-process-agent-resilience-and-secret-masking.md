# ADR-0001: In-process agent resilience, outbound secret masking, and batch read-only tools

- **Status**: Superseded by [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md). The Rust agent now owns recovery and masking. The specification below describes the retired Bun worker.
- **Date**: 2026-12-26
- **Owners**: Built-in Agent Worker (`packages/agent`), Agent Transcript (`internal/agent`)

## Context

Kipivo ships a first-party standalone `kipivo-agent` worker compiled with Bun 1.5 AOT (`--compile --aot --trim`) and supervised by the Go host (`internal/host`) over private stdio pipes.

Evaluating external agent hubs and proxy toolkits (such as local multi-subscription model gateways and external MCP batch-tool servers) highlighted three real operational gaps in the built-in worker:

1. **Inline credential exposure**: Path-level blocks (`tests/fixtures/sensitive-paths.json`) prevent opening `.env*`, `.ssh`, or key files, but developers and non-technical users routinely paste API tokens into prompts or store credentials inside ordinary configuration files (`docker-compose.yml`, scripts, fixtures). Without outbound redaction, those values cross the wire to remote model providers.
2. **Single-endpoint fragility**: A saved model profile previously targeted a single upstream endpoint. If that upstream remained unavailable (`429`, `502`, `503`, `504`, `529`, or connection reset) after short transient retries, the entire turn failed.
3. **Sequential exploration round-trips**: With `toolExecution: "sequential"` and single-file `read` / single-pattern `search`, inspecting five related files or searching three symbols required five to eight full LLM round-trips, multiplying latency and prompt-token cost.

However, solving these problems by copying external hub architectures—specifically running a local HTTP reverse-proxy gateway on `127.0.0.1` or exposing an MCP `run_checks` arbitrary shell tool—would expand Kipivo's local network attack surface and break its human-in-the-loop write/approval model.

## Decision

### 1. Session-scoped outbound secret masking at the `ModelConnection` boundary

- Implement `SecretVault` as a pure, SDK-free helper module enforced by [`scripts/architecture-checks/run.ts`](../../scripts/architecture-checks/run.ts).
- For all non-loopback endpoints by default (`maskSecrets ?? !isLoopbackHost(hostname)` in `model.ts`), mask high-confidence inline credentials (vendor API keys, PATs, AWS access keys, PEM private key blocks, signed JWTs, and URL userinfo passwords) into deterministic per-session ASCII placeholders (`__KIPIVO_SECRET_<N>__`) before outbound `stream()` and `summarize()` calls.
- Never persist raw secret values to disk, logs, or public events; keep local `agent.state.messages` unmutated.
- Restore placeholders on inbound responses via a chunk-boundary-safe `StreamUnmasker` across `text_delta`, `thinking_delta`, `toolcall_end` (`toolCall.arguments`), and final `AssistantMessage` payloads while leaving cryptographic block signatures (`thinkingSignature`, `textSignature`, `thoughtSignature`) untouched.

### 2. In-process provider fallback chains instead of a local HTTP gateway

- Allow each profile in `providers.ts` (`providers.json`) to reference up to three ordered backup profile UUIDs (`fallbackIds`).
- Maintain referential integrity on profile edits and removals: remap `fallbackIds` when a backup profile rotates its ID on the same origin, and prune references when a backup profile is deleted or changes its destination origin.
- Share a single `SecretVault` across the primary `ModelConnection` and its `fallbacks` so placeholders masked on one endpoint remain restorable after failover.
- Extend `recovery.ts` and `kernel.ts` with `RecoveryKind.SwitchFallback`: when an upstream fails with a transient/availability error before streaming visible output and primary transient retries are exhausted, switch to the next fallback connection, strip provider-specific `thinking` blocks, and recheck context compaction against the fallback model's `contextWindow`.
- Propagate optional non-zero `cacheRead`, `cacheWrite`, and `masked` counts through [`internal/agent/transcript.go`](../../internal/agent/transcript.go).

### 3. Bounded `batch_read` and `batch_search` within existing file-access guards

- Add `batch_read` (up to 8 file slices `{ path, startLine?, maxLines? }`) in `tools.ts`, routing every item through `verifyProjectRoot()`, `locate(..., "read")`, `O_NOFOLLOW`, hardlink and binary checks, deduplicated `JitInstructionsTracker` guidance, and `OutputStore` spill paging. Isolate per-file read failures inline so one missing path does not abort sibling reads, while still failing closed if the project root directory itself is replaced.
- Add `batch_search` (up to 5 ripgrep queries) in `search.ts`, sharing a single verified-file line cache per call so multi-pattern hits in the same file are validated and UTF-8 decoded once.

## Explicit Non-Goals

- **No local HTTP model proxy or consumer-subscription pooling**: Kipivo will not open a local HTTP proxy listener, rewrite third-party CLI configuration files, or pool consumer web subscriptions across external tools.
- **No arbitrary shell `run_checks` or unapproved batch writes in built-in Pi**: Built-in `kipivo-agent` continues to run without a shell execution tool; all writes continue to require an explicit `workspaceWrite` grant or Go-mediated patch review.

## Consequences & Verification

- **Positive**: Multi-file exploration uses 3–5× fewer model turns; transient upstream outages fail over transparently without opening local ports; accidental inline secrets are redacted before leaving the machine without corrupting file edits.
- **Trade-off**: Regex/structural secret detection targets high-confidence credential formats to avoid false positives on ordinary identifiers and Git SHAs; unstructured custom passwords without URL/key context still rely on user discretion and `sensitive-paths.json`.
- **Verification**:
  - Unit and integration coverage in `masking.test.ts`, `recovery.test.ts`, `providers.test.ts`, `tools.test.ts`, `native-tools.test.ts`, and `kernel.test.ts`.
  - Layering enforcement in [`scripts/architecture-checks/run.test.ts`](../../scripts/architecture-checks/run.test.ts) and desktop tool-grant contract tests in [`apps/desktop/pi_test.go`](../../apps/desktop/pi_test.go) and [`internal/host/packaged_test.go`](../../internal/host/packaged_test.go).
