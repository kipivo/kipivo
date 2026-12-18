# Runtime boundaries implementation plan

[Architecture decision](../adr/0028-runtime-boundaries-and-capabilities.md) · [Pi and daemon](../adr/0008-pi-and-daemon.md) · [Profile runtime](../adr/0026-profile-runtime.md) · [Verification guide](../verification.md)

**Target.** Deliver the runtime boundaries in ADR 0028 without rewriting the Go profile runtime, replacing MyGo, or moving credentials into the Pi worker.

**Current baseline.** The profile runtime already owns SQLite, credentials, admission, scheduling and permissions. `packages/pi-worker/src/pi-worker.ts` runs Pi in a bounded child process. The desktop exposes `run.capabilities`, and the current capability fields cover schedule, memory, web search, page fetch and delegation. The worktree has passed the repository check, the Go race suite and the desktop browser suite. P0 is complete and the P1a source boundary is now implemented. The remaining work is package-level protocol hardening, profile ownership parity and future runtime isolation.

## Delivery rules

1. Each step must leave the current desktop usable offline.
2. Go remains the authority for identity, storage, permissions, admission, cancellation and durable events.
3. The frontend may render a capability snapshot but never grants or dispatches an operation.
4. Pi receives bounded projections and protocol frames. It never receives provider credentials or unrestricted file paths.
5. A new runtime must define its owner, transport, capability lease, cancellation path, crash behavior and recovery evidence before implementation starts.
6. Every phase has a reversible migration. Do not combine a runtime move with a database migration unless the same acceptance case needs both.

## Phase map

| Phase | Scope                            | Main result                                                        | Entry condition                                        | Exit evidence                                                                  |
| ----- | -------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| P0    | Capability and proposal contract | One Go-computed capability snapshot and independent proposal slots | Current chat and schedule proposals pass               | Frontend and native bridge use the same snapshot, stale proposals are rejected |
| P1a   | AgentRuntime package boundary    | One maintained Pi worker package and one protocol entry point      | P0 contract is stable                                  | Build, protocol, worker crash and per-run isolation tests pass                 |
| P1b   | Profile ownership parity         | Embedded and daemon modes use one profile runtime contract         | Admission and event cursor tests pass                  | One writer, one receipt and recoverable readers in both modes                  |
| P2a   | LiveRuntime read-only host       | Foreground user-session capture with a native stop path            | Profile runtime and local capability leases are stable | Lock, logout, owner crash and Pi crash stop the session safely                 |
| P2b   | LiveRuntime reviewed control     | User-approved input control and realtime provider session          | Read-only capture is qualified on each platform        | Hard interrupt and lease expiry stop control within the platform target        |
| P3    | PluginRuntime consolidation      | Third-party extensions stay in isolated QuickJS/WASM execution     | Existing plugin catalog and trust tests are green      | Host I/O, credential and stale-approval probes are rejected                    |

P2 and P3 are independent after P1. A live-control release does not wait for a general plugin marketplace, and plugin work does not grant desktop-control capabilities.

## P0 — capability and proposal contract

### P0.1 Freeze the public capability shape

Keep the current fields in `internal/agent/run_capabilities.go`.

```text
RunCapabilities
├── proposals.schedule: bool
├── proposals.memory: bool
├── proposals.nextSteps: bool
└── tools
    ├── webSearch: unavailable | requires_approval | granted
    ├── webFetch: unavailable | requires_approval | granted
    └── delegation: unavailable | requires_approval | granted
```

Do not add `live` or `plan` placeholders. Keep `run.capabilities` as a local read. It accepts a verified Bot, provider, model and optional schedule zone and does not open Pi or consume a grant. `nextSteps` is now exposed because its review, expiry and dismissal behavior is implemented.

**Files and boundaries**

- Go resolution stays in `internal/agent/run_capabilities.go` and `apps/desktop/chat_operations.go`.
- The generated client remains `apps/desktop/src/mygo.gen.ts`. Regenerate it with `bun run generate`.
- Frontend reads stay in `apps/desktop/src/features/chat/run-capabilities.ts` and `features/providers/useModels.ts`.
- Dispatch still rechecks grants in `internal/agent/execute.go` and the relevant tool executor.

**Acceptance**

- A model with no tool-call support returns unavailable tools and no proposal tools.
- Memory review works without a timezone. Schedule review requires a valid IANA timezone.
- Revoking web search changes only web search. Fetch, delegation and proposals retain their own states.
- Changing Bot, model, workspace or catalog revision aborts the old read and cannot write its result into the new selection.
- A forged frontend capability or stale snapshot cannot dispatch a tool.

### P0.2 Complete proposal slots

Evolve `internal/agent/turn_draft.go` from whole-draft replacement into independent slots.

```text
TurnDraft
├── schedule proposal, optional
├── memory quote, optional
└── next steps, optional
```

Each slot carries its own proposal ID, source message ID, leaf ID, revision, run ID, creation time and expiry. Confirmation or dismissal clears only that slot. The transaction validates the slot against the accepted input message and current branch before writing the durable result.

Use `packages/pi-worker/src/pi-policy.ts` for the model-facing schemas and keep the Go validator authoritative. A proposal tool is a no-side-effect draft. It is never registered in the general executor.

**Acceptance**

- A memory quote and next-step suggestions can coexist in one turn.
- A schedule proposal cannot be created by an addressed, edited, regenerated, delegated or scheduled run.
- A branch switch, Bot revision or 15-minute expiry rejects the old slot without changing the conversation.
- A turn with complete answer text and only UI proposal calls can finish without an extra model request. A tool-only turn receives a minimal continuation.
- Repeated memory or next-step calls are ignored after the first accepted slot, without turning a valid completed answer into a failed run. Schedule calls remain exclusive and fail closed when repeated or mixed with executable tools. Invalid or incomplete first proposals still fail closed.

### P0.3 Add `suggest_next_steps`

Register it as a bounded echo proposal in the Pi policy. It returns one to three normalized suggestions and no external side effect. The frontend renders buttons beside the completed answer and sends a new explicit user message when one is chosen.

Keep ordinary chat and small talk out of the proposal path. The model must have completed enough work to justify a follow-up. The host still applies source, branch, expiry and count limits.

**Files**

- `packages/pi-worker/src/pi-policy.ts` and `packages/pi-worker/src/pi-policy.test.ts`
- `internal/agent/pi.go`, `context_layers.go`, `turn_draft.go` and proposal tests
- `apps/desktop/src/features/chat` for rendering, selection and dismissal
- `e2e/desktop.spec.ts` for coexistence, expiry, branch change and selection

The current P0.2/P0.3 implementation keeps schedule, memory and next-step proposals in one expiring draft with independent handles. Go validates source and revision bindings, while the desktop renders next-step buttons and submits a new explicit message after dismissal succeeds.

**Rollback**

Disable the tool in the policy and hide the slot. Existing schedule and memory slots remain readable and confirmable.

## P1a — AgentRuntime package boundary

### P1a.1 Establish one worker package

Move worker-specific TypeScript under `@kipivo/pi-worker` while preserving the current bundled executable and Protocol 4. The first change is organizational and must not alter the wire schema.

- Keep `tools/build-pi.ts` as the Standard and Slim build entry until package output is equivalent. It now compiles `packages/pi-worker/src/pi-worker.ts`.
- Move policy, resource and worker modules together. Preserve the generated asset path under `internal/piworker/assets`.
- Update `turbo.json`, `knip`, Oxlint, file-name checks and build scripts in the same change.
- Keep `internal/piworker/standby.go` as an optional prewarm path. A standby is claimed once and is discarded after it has seen conversation data.

### P1a.2 Make the worker contract explicit

Keep credentials, raw provider configuration, attachment paths and permission decisions out of worker frames. A run frame contains the selected model metadata, bounded transcript, tool definitions, plan projections and protocol limits. A result frame contains deltas, usage, tool proposals, bounded summaries and a clean completion state.

Go validates protocol version, sequence, frame size, request identity, tool schema and stop reason. A timeout, truncated frame, mismatched sequence or uncertain provider call ends the run without automatic replay.

**Acceptance**

- A fresh worker can handle a run, preview and advisory request with the same protocol implementation.
- A worker that receives user data is never returned to standby.
- Killing the worker leaves the profile runtime and other runs usable.
- Startup and standby handoff are measured before any move to a session pool.

## P1b — Profile ownership parity

Use the profile runtime from [ADR 0026](../adr/0026-profile-runtime.md) as the only Go assembly path. Embedded and daemon launches may differ in process lifetime, but they share recovery, scheduling, admission, event delivery and permission checks.

### Required work

- Keep the profile lock and writer ownership in Go.
- Register event listeners before the initial read and recover from a cursor gap through a bounded snapshot.
- Use the existing request receipt from [ADR 0021](../adr/0021-command-admission.md) for GUI, CLI and detached commands.
- Keep the daemon default change behind [ADR 0018](../adr/0018-daemon-first.md). First measure startup, idle cost, upgrade behavior, logout and crash recovery.
- Do not let a remote or detached client create a second embedded runtime.

**Acceptance**

Race two owners and verify one writer. Submit the same request ID concurrently and observe one conversation, one run and one model call. Disconnect a reader, miss a terminal hint and reconnect from its cursor. Switch accounts while a run is active and verify the old profile cannot deliver into the new view.

## P2 — LiveRuntime

LiveRuntime is a separate implementation track under `internal/live` or an equivalent package. It is not an extension of `packages/pi-worker/src/pi-worker.ts`.

### P2a Read-only capture

Define a platform-neutral Go interface with explicit lifecycle methods.

```text
LiveSession.Start(ctx, lease) -> SessionInfo
LiveSession.Capture(ctx, request) -> FrameHandle
LiveSession.Stop(ctx, reason)
LiveSession.Interrupt(reason)
```

Implement one platform bridge at a time.

- macOS uses ScreenCaptureKit and Accessibility APIs.
- Windows uses DXGI and the interactive user session.
- Linux uses the selected PipeWire and input integration supported by the target desktop.

Start with capture and a visible user-owned session. Store handles and redacted summaries rather than raw streams in the profile database. The Go host owns the provider connection and the lease.

### P2b Reviewed input control

Add a `session` proposal only after P2a passes. The proposal includes a goal, constraints, target application or window scope and an expiry. The user confirms it in the desktop UI. Every input action checks the lease and current interactive session.

The native interrupt must be independent of Pi, the frontend event loop and the provider connection. Mouse movement, the configured emergency shortcut, screen lock, logout, owner shutdown or a provider disconnect must stop control.

**Acceptance**

- Pi crash does not prevent the emergency stop.
- Lock and logout stop capture and input and invalidate the lease.
- A stale or duplicated session command cannot inject input.
- Raw screen and audio data never enter the Pi JSONL protocol.

**Rollback**

Disable session proposals and keep the capture bridge unavailable. Existing chat, task and plugin flows continue without the LiveRuntime package.

## P3 — PluginRuntime

Retain official Pi extensions in the bundled AgentRuntime. Third-party code uses the existing QuickJS/WASM path and is tightened before adding new APIs.

### Required work

- Keep a fixed module allowlist, bounded heap and interrupt deadline.
- Expose no credentials, filesystem handles, sockets or arbitrary child processes.
- Bind each activation to the package hash, Bot revision and catalog revision.
- Apply the trust gate so untrusted configurations can only narrow access.
- Mark attachments, web results, MCP replies and delegated output as escaped untrusted data before prompt assembly.

**Acceptance**

Run hostile plugin inputs, package replacement, stale approvals, oversized output, timeout and cancellation tests. Verify that a plugin cannot read a credential, open a file, access arbitrary network resources or invoke a desktop capability.

## Release gates

| Gate | Required evidence                                                                        | Blocks                         |
| ---- | ---------------------------------------------------------------------------------------- | ------------------------------ |
| G0   | `bun run check`, generated bindings reviewed, Go race suite and browser capability cases | All later phases               |
| G1   | Proposal coexistence, expiry, branch invalidation and no-extra-request cases             | P1a package move               |
| G2   | Worker crash, frame corruption, standby discard and protocol replay tests                | P1b ownership changes          |
| G3   | Embedded and daemon parity, one-writer race, cursor recovery and account switch          | P2 live work                   |
| G4   | Platform read-only capture, lock/logout/owner crash handling and native interrupt probe  | P2b input control              |
| G5   | Plugin isolation and trust-gate probes on supported platforms                            | New third-party extension APIs |

## Explicit non-goals

- No Go-to-Rust or MyGo-to-Tauri rewrite.
- No full Event Sourcing migration.
- No long-lived Pi session pool before a startup benchmark justifies it.
- No provider credential or unrestricted host I/O in Bun.
- No raw live audio, video or input stream in Pi JSONL.
- No frontend-only authorization or natural-language regex permission layer.
- No cloud service requirement for local chat, schedules or recovery.

## Completion criteria

ADR 0028 can move from Proposed to Adopted only when G0–G3 are complete and P2 and P3 have platform-specific owners and test plans. Live control remains disabled until G4 passes. A new capability or runtime after adoption requires an owner, lease, cancellation path, trust boundary and recovery evidence in its own change.
