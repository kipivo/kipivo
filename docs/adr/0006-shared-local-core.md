# ADR-0006: Optional local core and replaceable agent sessions

- **Status** Superseded by [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md). The Rust WebSocket service replaces the earlier local transport. The desktop retains native account and permission checks.
- **Date** 2026-12-27
- **Owners** Go host, terminal, desktop and Rust helper

[ADR-0007](./0007-native-loop-and-client.md) updates per-session execution, task subscriptions and Rust process reuse. The supervisor and grant boundaries below still apply.

## Context

The desktop, CLI and TUI already share code, storage formats and a task queue. Running more than one client raises two different requirements. A user may want one process to supervise model workers and keep the queue alive. They still need to know which window requested a write and which conversation a stop affects. Exposing the whole WebView API would give a local caller control over unrelated windows and grants.

## Decision

### Supervision and discovery

`kipivo serve` runs in the foreground and holds one supervisor lock per private profile. It validates the bundled Rust capabilities, generates a fresh local endpoint and secret, and atomically publishes them to a private profile file. The transport uses a private owner-only socket directory on Unix and a local named pipe restricted to the user's SID on Windows. A mutual challenge checks possession of the profile secret before any project or conversation data is sent. Processes that can already read the private profile are inside this trust boundary.

Clients check the supervisor lock before dialing. A missing endpoint or unlocked stale record allows ordinary standalone operation. A live supervisor with an incompatible protocol or a failed handshake produces `CORE_UNAVAILABLE`. Shutdown stops accepting connections, cancels clients, closes workers and removes the endpoint. The separate queue lock still serializes execution. An existing detached worker can finish in place. Pausing the queue does not terminate shared conversations.

### Calls and state

The service accepts at most 64 simultaneous connections and 16 built-in sessions. A frame is a length-prefixed JSON object of at most 4 MiB. A connection carries a status query, model list, bounded specialist read or one conversation. The server rechecks project identity. A conversation expires after 30 minutes of inactivity. A model turn has a ten-minute service limit.

Each conversation owns a fresh Pi worker. Events and tool requests return on that connection. The client runs native tools with the active turn's permissions, including any approval and undo state. A reply must match the waiting tool and cannot inject a second command. A stop identifies the current turn. After a cooperative stop the worker retains completed context. On transport failure the caller can connect again for a later turn with its own completed history. The runtime never replays a potentially billed request.

The [agent runtime](../../internal/agent/runtime.go) knows how to connect, invoke and close a session and assemble a bounded reply. Its generic scope belongs to Go host policy. The [adapter catalog](../../internal/host/agent_drivers.go) supplies a factory, grants, program validation and cancellation policy. The same contract accommodates a future native loop without moving provider behavior into the window. Codex, Pi CLI and ACP stay at the client. Background jobs use fresh restricted workers.

### Specialist operations

Go selects the bundled `kipivo-core` binary, argument shape and output budget. A shared read can request the Git view, summary, status, log, selected commit metadata, an outline or a project map. A single `git-view` call shares one repository handle across summary and status. It does not freeze concurrent filesystem changes. The reviewing client alone verifies membership before local blob inspection. Checkout proofs, Git mutations, approvals and file publication stay with the owning Go process. The macOS Seatbelt launcher remains restricted to approved local requests.

## Explicit non-goals

- No TCP listener, remote Relay transport, package-supplied commands or untrusted plugins.
- No browser-facing RPC, arbitrary executable arguments, PTY attachment or cross-client session takeover.
- No sharing of model history, account sessions, per-turn grants or undo state between clients.
- No model-loop rewrite, Rust FFI or system service installation.

## Consequences and verification

One supervisor coordinates the clients while each live conversation still costs a process. A supervisor crash interrupts its foreground requests. Completed conversation history belongs to each client. Users can run standalone at any time when the supervisor is absent.

Transport tests cover authentication and malformed input. Host tests exercise profile isolation, exclusive startup, stale descriptors, denied operations and shared reads. The legacy Go terminal tests (`apps/cli/interactive_test.go`, removed under [ADR-0012](./0012-rust-cli-core-and-go-desktop-broker.md)) covered simultaneous clients, cancellation, undo and disconnect without replay. [Desktop tests](../../apps/desktop/pi_test.go) exercise the same model contract in both modes, and [Rust tests](../../crates/core/tests/git.rs) compare the combined Git output to the separate operations.
