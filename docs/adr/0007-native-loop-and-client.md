# ADR-0007 · Native model loop, client state and bounded recovery

## Status & Context

Superseded by [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md). The [desktop session](../../internal/desktop/session.go) and receipt journal retain the request and subscription model. The Rust agent now owns provider turns and recovery.

This record refines [ADR-0006](./0006-shared-local-core.md). The desktop, interactive terminal and scripted CLI can share a supervisor. They need the same behavior when a reply is lost, a task finishes in another process or a provider is unavailable. Spawning an SDK worker for every compatible model and reopening a helper for every read also adds overhead.

## Decision

### Keep model execution replaceable

A connection selects its engine explicitly. Existing profiles use Pi. For an OpenAI Chat Completions endpoint the user can choose Go. The Go loop accepts completion, tool and event callbacks. It has no HTTP client, file handles or approval dialogs. The host adapter checks the approved connection, project and checkout before contacting a provider or handling a tool call. It accepts bounded JSON and SSE, supports cooperative cancellation and refuses redirects. A partial response cannot authorize a tool.

A Go session lives in the current host or in the authenticated supervisor. It does not start an SDK worker for inference. Pi sessions keep their isolated worker. The settings adapter remains the only writer of connection records. Switching engine changes the connection identity. No automatic fallback crosses engines. Both engines execute tools in the client that owns the grants. The same restrictions apply to detached jobs.

Only completed text pairs survive in the Go loop. It keeps at most 32 pairs and discards the oldest whole pairs to fit an estimated window. Tool output is bounded and lives for the current turn. The loop validates the batch before dispatch, limits a turn to 32 calls and 12 completion steps, and reserves the last step for the final answer.

### Separate the client from presentation

The original Go client owned request identity, model selection and the lifetime of task subscriptions. The desktop session now coordinates request IDs and task feeds while the host manages model selection. A host revision change invalidates the previous view. The host alone manages accounts, native permissions, approved executables, writes and undo. The legacy Go terminal view (`apps/cli/tui/`, removed under [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md)) received copied state and callbacks from the CLI and could not import native services.

### Recover observations without repeating actions

A request ID represents one user intent within one profile and account. A per-ID file lease excludes concurrent admissions across processes. A prompt receives a durable reservation before inference. A task mutation, its receipt and the corresponding journal updates commit in one queue replacement. Filesystem cleanup that crosses this transaction boundary can end in an unknown state. Authentication and revision checks still apply to receipt reads.

Receipts contain an input digest, opaque identifiers, action and state. They contain no prompt, result, tool payload or key. A matching duplicate can recover a task's current state or the last reply of the same open conversation. It cannot obtain a different client's answer. A changed payload conflicts. Lost connections and abandoned reservations are uncertain. Clients never automatically replay them. The ledger keeps up to 256 entries per owner and 2,048 per profile. An evicted ID offers no deduplication guarantee.

The task journal keeps 256 recent changes. Cursors are scoped to the account and project. A new or stale cursor gets a snapshot. Otherwise the host returns changed summaries, current ordering, unread count and service state. The client reduces these into one projection for its subscribers. It observes the containing directory before reading the queue to avoid missing atomic replacements. Timed resynchronization covers missed notifications and filesystems without watchers. A terminal waiter fetches the full answer only on completion.

### Bound the lifetime of the Rust helper

The Rust [framed reader](../../crates/core/src/reader.rs) handles a closed list of Git metadata and Tree-sitter operations. Each host or supervisor starts at most one reader on demand. Reads are serialized and reopen the repository. Project or binary changes, broken frames, cancellation, shutdown and a minute of inactivity retire the process. Blob inspection, task checkout proofs and sandbox launches retain their dedicated paths. A failed read is never replayed automatically.

## Explicit Non-Goals

- No remote listener, automatic system startup or sharing of conversation credentials between UI clients.
- No durable chat-body journal or guarantee of exactly-once execution at an external provider. Inspect uncertain requests and any local writes before starting another intent.
- No replacement of provider-specific Pi support, external CLI protocols or the Go write policy. Rust has no general command dispatcher on the read channel.

## Consequences & Verification

This decision introduced local IPC and helper protocol 2. [ADR-0008](./0008-project-index.md) extends the reader and moves both to version 3. Restart an older foreground service when upgrading. Code paths for Go and Pi have separate integration fixtures. The shared model store and provider restrictions must stay consistent across both implementations.

Run `bun run check:all` for the loop, transport, receipt, projection, Rust and boundary tests. Run `bun run cli terminal test` for recovery across real CLI processes and `bun run --filter desktop test:e2e` for the native connection form and conversation flow. All fixtures use disposable data and loopback model endpoints.
