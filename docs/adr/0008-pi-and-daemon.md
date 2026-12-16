# 0008 — Pi execution and optional background ownership

**Adopted.** This extends [run ownership](0003-run-ownership.md) and [account workspaces](0007-account-workspaces.md).

## Decision

We want to use the upstream Pi agent loop for interactive, scheduled and CLI work, preserve the local permission model, and allow a user to keep schedules active after closing the desktop app.

[The Bun worker](../../tools/pi-worker.ts) runs [Pi agent core](https://github.com/earendil-works/pi/tree/main/packages/agent) once per run. A Go port would simplify packaging but would add a separate implementation to track. Embedding a compiled worker costs space and a cold process launch. It keeps the frontend offline and removes the need for a system JavaScript installation. There is no persistent JavaScript service.

[Protocol 2](../../internal/piworker/session.go) uses private pipes and a single worker for the lifetime of a run. The [Bun policy](../../tools/pi-policy.ts) selects plan projections, attachments, notes and complete turns, including after tool calls. It chooses whether to generate a summary, reuse a verified prefix or keep the raw suffix. Go resolves the authorized branch, validates the cache fingerprint and counts rendered requests locally. The worker receives source positions and token counts during budgeting. Only Go resolves attachment paths.

A `policy` request has a strictly increasing sequence number. Go accepts `measure` probes and one matching `decision`. Previews and [advisory operations](../../tools/pi-advice.ts) use separate short-lived sessions. The protocol cannot dispatch a model or tool during estimation. Go validates suggested quotes against eligible user text, maps local step identities and enforces explicit approval. Each decision has a 20-second deadline and each frame is bounded to 16 MiB. Plugin inspection and invocation retain their separate version 1 entry point.

A `run` frame supplies a bounded transcript, tool definitions and model metadata. Pi requests numbered model turns, validates tool schemas and chooses the next action. The same child can ask for counts before a follow-up. Bun supplies a default limit of six turns. Go verifies the negotiated limit on every turn and enforces explicit overrides. An incomplete or filtered tool proposal cannot be dispatched. The worker receives the provider stop reason to decide when to finish.

For an explicit conversation reference, Go supplies lengths of eligible messages from the selected branch. [Bun](../../tools/pi-resources.ts) chooses the span and labels. Go assembles the exact review text from the original messages, verifies the source again at approval and sends only that reviewed projection. A direct address bypasses skill matching, including in previews. The [Go adapter](../../internal/agent/pi.go) streams provider deltas to the durable log and returns the completed turn to Pi. A tool request identifies a pending proposal. Go looks up the original arguments and rechecks the permission, including the scheduled or interactive trigger. Cancellation terminates the child. Unexpected frames and process failure end the run without replaying an uncertain request. The agent loop process receives neither provider credentials nor plugin code.

## Skills, tool plugins and MCP

A profile stores text packages, their content hashes, per-Bot bindings, and a per-Bot MCP catalog in SQLite. Review the contents before enabling a package. Replacing a package invalidates its bindings. [Command selection](../pi-resources.md) uses one snapshot per run. Go releases the read transaction before asking the worker to select a skill or render a template. Admission checks the catalog again before adding a user turn. Successful reads pin a process-local activation for subsequent tools and model calls. Explicit skills include their instructions and references named in the skill body. Automatic matching also advertises a per-skill file reader to interactive models with tool support. Each approved read checks its Bot, activation, version and exact package path. The event log omits the file contents. Prompt templates expand as user input and never grant tool access. A run records the selection and hash. Skills confer no additional permissions.

The [plugin worker](../../tools/pi-plugin.ts) supports a subset of Pi tool extensions. Go uses esbuild to strip TypeScript syntax from one in-memory module. A separate process handles each inspection and invocation, evaluating JavaScript inside QuickJS compiled to WebAssembly. The VM has a fixed module list, bounded heap and interrupt deadline. It exposes no host I/O callbacks. [Go](../../internal/extensions/plugins.go) validates schemas and arguments and binds the reviewed catalog and source hash to the profile. Replacing a plugin removes its Bot bindings. Each activation generates a new capability per tool so a stale approval cannot authorize the next activation. See the [plugin guide](../plugins.md) for the supported API.

MCP discovery uses the [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) on a literal loopback address with an explicit port. Re-discovery replaces the catalog and disables it until confirmed. The server can perform actions with its own privileges. Only enable trusted servers. Go checks the current catalog immediately before dispatch. A run grant covers one namespaced MCP tool. Scheduled runs cannot use an interactive grant.

## Background mode

The default tray process owns the profile. If the user starts the same desktop binary with `--daemon` first, the daemon owns the profile, scheduler and run manager. The GUI retains account operations, the theme sync queue, window focus and OS notification delivery. Both processes verify the session before mounting the profile. Sign-out and background revocation close the profile. Exiting the GUI leaves the daemon running. Offline periods keep the current verified workspace under the existing session policy.

The [local transport](../../internal/localrpc/socket.go) uses HTTP over a Unix socket with a per-user 0700 directory and 0600 socket. Both ends verify the effective UID. The operating system account is the trust boundary. Other processes running as that user can access the active workspace while this mode is enabled. A file lock protects stale socket cleanup. Long paths use a hashed directory under /tmp. Calls are scoped to the current owner. Wakeups may coalesce and clients replay committed events. The CLI uses the scheduled permission scope for detached runs.

The GUI checks the app version and wire protocol on connection. For upgrades, stop the existing daemon, then launch the replacement before the GUI. Stopping drains the scheduler and cancels outstanding runs. The profile lock prevents a second SQLite writer. The daemon is started explicitly and has no installed OS service. Once the GUI exits, results accumulate in the task inbox. System notification delivery needs the GUI process.

## Revisit when

Revisit worker reuse if measured startup cost dominates runs. Revisit a supervised login service if reliable restart after logout or crash is needed. Any general Pi extension loader needs an explicit permission and isolation design before it can run third-party code.
