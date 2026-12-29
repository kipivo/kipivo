# ADR-0012 · Rust CLI core and Go desktop broker

## Status and context

Partially Implemented (desktop agent loop migrated to Go). The desktop built-in agent loop and provider SDK now run natively in Go (`internal/ai/` + `internal/host/agent_go.go`), while Rust `kipivo-core` remains the single bundled native helper for Tree-sitter code analysis, Git reads/diffs, project search, and Seatbelt sandboxing, and `crates/cli` continues to power the standalone Rust CLI. Desktop ownership of local permissions, account state, settings, history, task execution and worktree review remains in Go. A future move of any durable desktop state requires a migration and recovery plan.

Separate provider loops in Go and a Bun-compiled desktop worker required duplicate protocol adapters, platform downloads and validation. The project now shares a Rust library between two products. The desktop keeps generated MyGo bindings and explicit native consent. The terminal can run without a desktop installation.

## Decision

### Runtime ownership

| Component                                          | Responsibilities                                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/cli`                                       | The user-facing `kipivo` binary, argument parsing, provider and configuration commands, streaming `ask`, REPL, undo and service commands. Its only internal dependency is `kipivo-core`.                                        |
| `crates/core`                                      | The shared library and the desktop's `kipivo-core` executable. It composes the agent, project tools, file operations, SQLite storage, WebSocket service and framed project reader. Only this crate enables the sandbox feature. |
| `crates/agent`                                     | SSE decoding, provider protocols, tool orchestration, context limits, masking, cancellation and recovery. It receives tool definitions and an executor from its caller.                                                         |
| `crates/git`, `crates/analysis`, `crates/security` | Local Git queries and diffs, project search and syntax, sensitive paths and platform sandboxing. Core combines Git and analysis without a dependency between the two.                                                           |
| Go desktop host                                    | Workspace and account identity, grants, local model profiles, external agent processes, ACP, PTYs, desktop edits and undo, browser isolation, foreground search, settings and history, task and routine execution.              |
| MyGo and React                                     | Typed window bindings, streamed events and presentation. Native window operations stay in `internal/window` and native tray views in `internal/nativeui`.                                                                       |

Each window uses a [desktop session](../../internal/desktop/session.go) for request IDs and task subscriptions. The Go host owns the task queue and uses [calendar rules](../../internal/schedule/rule.go) for both previews and dispatch. The host selects and approves each shell before passing its launch parameters to the [interactive PTY manager](../../internal/terminal/manager.go). ACP commands stay in the host and cannot use a UI terminal handle.

The process boundary avoids linking Tokio or native Rust libraries through CGo. Desktop archives ship one helper. Terminal archives ship the CLI, notices and usage guide. Project search uses Rust libraries. The external Pi CLI remains an independently installed adapter.

### Local protocol

The launcher starts `kipivo-core serve` on an ephemeral IPv4 loopback port. The CLI can run the same service via `kipivo serve`. A profile-private bearer token authenticates WebSocket upgrades. The service checks the Host header and rejects any Origin header. The WebView never connects to this socket.

Protocol 2 transfers typed broker tool schemas on `turn.start`. Rust contributes the project read tools. The Go catalog provides the schemas for authorized writes and edits, task proposals, browser calls, web search and read-only local command lookup. Only the Go host resolves command names and redacts locations. Lookup grants no execution rights. The broker rechecks the current turn before performing a callback. The CLI can explicitly enable its own write tool. [ADR-0005](./0005-database-backed-provider-credentials-and-web-search.md) defines the search routes.

Each connection owns its run IDs, callback IDs and cancellation tokens. Closing the socket releases the associated state. A connection permits up to 32 active turns and 32 queued outbound frames. Slow operations and model probes run outside the read loop. Replies to broker calls and stop requests can proceed while a probe is waiting. Desktop and CLI consumers deliver events in order and can cancel on delivery failure.

The desktop reconnects for a subsequent request. It may repeat a known read after a transport failure. A turn, tool dispatch or mutation with an uncertain outcome must never be replayed automatically. A caller can explicitly recover an idempotent task creation by reusing the request ID and payload.

### Persistence and execution

The Rust service stores settings, tasks, routine records, saved history with FTS5 and file undo receipts in `kipivo.sqlite3` with WAL. Settings patches and task state transitions use transactions. Task notifications contain revision and change metadata only. Consumers read the authoritative snapshot. Creating a queue record does not run an unattended agent.

CLI model keys live in the selected profile's private `providers.json`. Adding a connection requires explicit input to store a key and preserves the prior default. CLI conversations are ephemeral by default. Changing the REPL connection clears conversational context and returns to read-only mode. Project selection and profile instructions persist. Built-in desktop conversations and the REPL retain bounded successful exchanges. Neither a cancelled question nor an incomplete answer becomes a future prompt. Desktop optional history, account isolation, approval journals and worktree cleanup stay with the existing Go stores and worker.

Desktop workers require a live window for the task owner unless the user explicitly approves `runAfterQuit` in the native confirmation. Existing records lack that permission. The [session locks](../../internal/host/task_session.go) release on process exit. A worker skips ineligible owners and checks cancellation before publishing a result.

### Alternatives and remaining work

A direct WebView socket would expose a second transport and complicate native consent. A Go copy of provider streaming would duplicate protocol recovery and validation. Keep these concerns behind the generated IPC and the Rust loop respectively.

The initial migration described a fully unified store. Current desktop and CLI profiles have distinct identity and permission semantics. Carry those invariants across a future migration before retiring a Go store. A replacement for the desktop worker must preserve explicit scheduling consent, account isolation, cancellation, worktree verification and recovery after a crash.

## Verification

[Architecture checks](../../scripts/architecture-checks/rust.ts) enforce the six-crate graph, inherited dependencies, binary targets and sandbox opt-in. [Connection tests](../../crates/core/src/serve/connection.rs) exercise cancellation and crossed callbacks. [Go integration tests](../../internal/corews/turn_test.go) use the real helper. [Terminal smoke tests](../../scripts/terminal/smoke.ts) exercise a relocated binary with disposable data and a fixture provider.

Run `bun run check:all`, `bun run --filter desktop test:e2e`, `bun run build:desktop`, `bun run cli desktop verify-bundle`, `bun run cli desktop smoke` and `bun run build:cli` for runtime or packaging changes. Linux release jobs build on glibc 2.34 for both supported CPUs and check the extracted executable's version requirements.
