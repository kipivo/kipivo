# 0028 — Separate trusted, agent, live and plugin runtimes

**Proposed · 2026-12-18.** Defines the target architecture for local-first Bots and future desktop control. It refines [Pi execution](0008-pi-and-daemon.md), [daemon ownership](0018-daemon-first.md), [profile runtime](0026-profile-runtime.md), and [desktop routing](0027-desktop-spa-router.md). The [implementation plan](../plans/runtime-boundaries.md) sequences the work. It does not change the current ownership default or require a rewrite before the migration gates are met.

## Context

Kipivo needs to combine four properties that have different failure and security boundaries.

- A local profile must keep credentials, SQLite, scheduling, admission and permissions under one trusted owner.
- Pi should remain the fast-changing agent layer so Kipivo can use its model adapters, extensions, prompts and Bot ecosystem.
- Background work must survive a closed window without creating a second writer or a second authority.
- Future screen, audio and input control needs native operating-system APIs and an immediate user interrupt. It cannot depend on a Bun process or a queued JSONL message.

The current repository already has most of these boundaries. Go owns the profile runtime and native bridge. A bundled Bun worker runs Pi once per run. QuickJS in WebAssembly evaluates third-party plugins. The desktop window can share a profile with an optional daemon. Recent capability work moves proposal and tool availability into a Go-computed `RunCapabilities` snapshot.

The remaining risk is architectural drift. A new feature could put credentials in the worker, make the frontend decide authorization, send a high-volume live stream through the agent pipe, or give a third-party plugin the same trust as an official Pi extension. This record fixes the long-term boundaries while preserving incremental delivery.

## Decision

### Runtime ownership

Kipivo has one trusted profile runtime and three separately governed execution environments.

| Environment         | Owner and purpose                                                                                                                          | Access boundary                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Profile runtime** | Go. Owns identity, credentials, SQLite, scheduling, admission, permissions, recovery, local clients and durable events.                    | May access the profile store and native capabilities after the applicable permission check.                                             |
| **AgentRuntime**    | Bundled Bun and Pi. Runs one bounded Pi session per run, preview or advisory operation.                                                    | Receives a bounded request and returns protocol frames. It has no provider credentials, direct profile writes or unrestricted host I/O. |
| **LiveRuntime**     | Go plus small platform bridges, hosted in the logged-in interactive user session. Provides future screen capture, audio and input control. | Direct native APIs and a realtime provider connection. It is stopped on logout, session loss, owner crash or the hard interrupt signal. |
| **PluginRuntime**   | QuickJS compiled to WebAssembly in a separate process. Runs third-party skills, plugins and untrusted extension code.                      | No host I/O callbacks, credentials or arbitrary process access. Memory, modules and execution time are bounded.                         |

The desktop window, CLI, tray and later local clients are clients of the profile runtime. MyGo remains the current desktop shell and Go remains the trusted implementation language. A future `kipivod` process may become the default owner under [ADR 0018](0018-daemon-first.md), but the embedded and daemon modes continue to share the same profile runtime during migration.

The AgentRuntime and LiveRuntime never share a process solely for convenience. A Pi failure must not disable the live interrupt, and a live session must not inherit the agent's prompt or extension state.

### Control plane and data plane

Control messages use the existing typed local bridge and bounded worker protocol. They contain operation IDs, run or session IDs, capabilities, metadata, handles, summaries and bounded text. The protocol keeps version negotiation, sequence numbers, frame limits, cancellation and clean completion from [ADR 0008](0008-pi-and-daemon.md).

High-volume or latency-sensitive data stays on its owning data path.

- Screen frames, audio and input events travel directly between the LiveRuntime, the operating system bridge and the realtime provider. They do not pass through Pi JSONL.
- The AgentRuntime receives references or bounded projections for attachments and live results. Go resolves paths and verifies access before creating a projection.
- The frontend renders handles and summaries and asks Go for authorized data. It does not become a second storage or permission owner.

### Durable state and events

SQLite remains the single durable store with WAL, FTS5 and JSON support where appropriate. Kipivo uses a hybrid state model.

- Transactional tables hold the current run, task, conversation, approval, schedule and profile state needed for efficient reads and mutation checks.
- An append-only `run_events` stream records committed run changes for recovery, subscriptions, audit views and bounded replay.
- A state change and its event are committed in the same SQLite transaction. A projection or notification never becomes the source of truth.
- Backups and migrations retain the existing snapshot and recovery rules. Deleting private data may remove or redact event bodies according to the retention policy without requiring a complete event-log rebuild.

This deliberately avoids full event sourcing. Event records provide evidence and delivery cursors while current state tables keep ordinary reads, deletion and schema evolution practical for a local desktop application.

### Capabilities and proposals

Before a run, Go computes a `RunCapabilities` value from the verified Bot, model, trigger, workspace, current grants and runtime availability.

- Proposal capabilities are booleans for the currently supported no-side-effect drafts such as `schedule`, `memory` and `nextSteps`.
- Tool capabilities use `unavailable`, `requires_approval` and `granted`.
- The snapshot describes what may be exposed to the agent and frontend. It never authorizes execution by itself.
- Go rechecks the current grant, source binding, branch revision, run identity and operation scope immediately before every tool or approval action.
- Child, scheduled, addressed, edited and regenerated runs receive a narrower scope unless their explicit command supplies the required authority.

All model-originated UI suggestions use one proposal protocol. The current families are `hint`, `persist`, `task` and the future `session` family for a reviewed desktop session. A proposal is a bounded draft, not a tool execution. It binds to the accepted input message, conversation leaf, revision and run, expires after a short review window and is invalidated by a branch change or account switch. The frontend renders and confirms it. Go owns validation and persistence.

Proposal slots are independent. A memory quote may coexist with next steps or a schedule. Dismissal and confirmation clear only the selected slot. A turn may keep a small bounded number of proposals, with the exact limit defined by the protocol rather than by frontend heuristics.

Natural-language regular expressions are not an authorization layer. Explicit commands, UI actions and shortcuts remain direct user intent. Other natural-language intent goes through the Pi turn and the proposal protocol.

### Pi extensions and trust

Official extensions that are shipped with Kipivo run in the bundled AgentRuntime and are reviewed as part of the application build. They may expose proposal or prompt hooks, but they still cannot bypass Go admission or permission checks.

Third-party skills, plugins and MCP servers remain separate trust domains.

- Plugin code runs in PluginRuntime with a fixed module list, bounded memory and an interrupt deadline.
- A trust gate defaults to deny for untrusted packages and only permits reviewed declarations to narrow or grant a capability.
- A package replacement, catalog revision or activation creates a new capability identity. A stale approval cannot authorize the replacement.
- Attachments, web results, MCP responses and delegated Bot output enter prompts through explicit escaped untrusted-data boundaries.
- A skill or prompt template can shape context. It cannot grant a provider, file, network or desktop permission.

### Live sessions

Live control is a separate product surface and runtime. It is hosted in the current interactive user session because macOS screen and accessibility permissions and Windows interactive-session isolation do not make a background service a safe desktop controller.

The profile runtime may create a reviewed LiveRuntime session after the user accepts a `session` proposal. The session receives a goal, constraints and a capability lease. It returns summaries, timing and authorized screenshot handles to the AgentRuntime after completion. It does not place raw video or audio in the agent protocol.

The hard interrupt is native and independent of Pi. User mouse movement, the configured emergency shortcut and loss of the interactive session must stop input injection within the platform target. Locking the screen, logging out, revoking the workspace or losing the owner stops the session and invalidates its lease.

## Migration

The target is delivered in small, reversible steps.

1. **P0 — expose one capability contract.** Keep the current profile runtime and worker. Compute `RunCapabilities` in Go, read it through one local query, and keep proposal slots independent. Finish `suggest_next_steps` on the same protocol. No live fields or unused capability placeholders are added early.
2. **P1 — consolidate the agent boundary.** Move worker-specific code under `@kipivo/pi-worker`, keep one disposable worker per run, and retain standby prewarming only as a measured startup optimization. Define the control protocol and extension entry points once. Update build, lint, package and generated-client checks together.
3. **P1 — make local ownership uniform.** Exercise embedded and daemon modes through the same profile runtime, admission receipt, event cursor and recovery tests. Change the default owner only after startup, idle cost, upgrade and logout behavior meet the gates in ADR 0018.
4. **P2 — prove LiveRuntime.** Add one platform bridge at a time. Keep it in the foreground user session, begin with read-only capture, then add reviewed input control and the native hard interrupt. Test lock, logout, owner crash and Pi crash before connecting a realtime provider.
5. **P2 — expand PluginRuntime.** Migrate third-party extension entry points to the isolated process and reject host callbacks by default. Keep official bundled extensions separate so Pi compatibility does not weaken plugin isolation.

No step requires rewriting the Go kernel in Rust, replacing MyGo, moving SQLite into Bun, adopting a cloud execution service or making the frontend responsible for agent decisions.

## Alternatives and consequences

### One all-in-one process

Putting Go, Pi, plugins and live control in one process reduces IPC. It also combines unrelated crash, credential and input-control boundaries. A Pi extension or model loop could delay the emergency stop or expose the profile store. The separate runtimes keep the failure modes explicit.

### Full event sourcing

Making every table a projection would simplify one kind of replay. It would make privacy deletion, event schema migration and ordinary local queries substantially harder. The hybrid state and event model retains recovery and cursors without making historical events the only representation.

### Long-lived Pi session pools

A session pool can reduce process startup further, but it increases context residue, configuration invalidation and lifecycle complexity. One worker per run with optional standby handoff keeps isolation measurable. Revisit only with a benchmark showing startup dominates user-visible latency.

### Live control inside the desktop daemon

A daemon is useful for background work but is not a safe owner for an interactive desktop session on every supported platform. Keeping LiveRuntime tied to the current user session gives the emergency stop a clear operating-system boundary.

### Tauri or a Rust rewrite

Tauri and Rust remain viable choices for a greenfield product. They do not address the primary Kipivo risks, which are ownership, authorization, extension trust and stream separation. The current Go and MyGo boundary already satisfies those needs and avoids a migration that would delay user-visible safety work.

## Verification and revisit

Before marking this record adopted, verify the following on each supported platform.

- Race embedded and daemon owners, switch profiles, lose replies and reconnect. There must be one writer, one accepted admission and one recoverable event cursor.
- Kill AgentRuntime during a run and confirm the profile runtime remains usable. Kill or disconnect LiveRuntime and confirm the native interrupt still stops control.
- Attempt to reuse a proposal after a branch change, expiration, Bot revision, account switch or run replacement. Every stale proposal must be rejected without changing durable state.
- Run an untrusted plugin with hostile input and confirm it cannot read credentials, files or arbitrary network resources.
- Confirm the browser and MyGo clients render the same capability snapshot while Go rechecks authorization at dispatch.
- Measure worker startup, standby handoff, memory retention and idle cost before changing the one-worker-per-run rule.
- Exercise lock, logout, screen lock, owner crash and provider failure for LiveRuntime before enabling input control.

Revisit this record if a supported platform requires a different interactive-session host, if multiple independent profile writers become a requirement, or if a new provider makes the current control and data paths insufficient. A new runtime or capability must come with its own owner, trust boundary, lifecycle and recovery evidence.
