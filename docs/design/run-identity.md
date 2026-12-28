# Run identity and cancellation

**Status** — Implemented in the [desktop runtime](../desktop/agent-runtime.md). Go assigns an opaque ID to each foreground attempt. The WebView sends this ID to `Desktop.stop`.

## Two attempts can share one revision

A workspace revision answers “Is the caller looking at the current project and chat?” A run ID answers “Which attempt should stop?” The distinction matters before the first external agent approval.

| Order | Host interaction                                     | Outcome                                                                 |
| ----- | ---------------------------------------------------- | ----------------------------------------------------------------------- |
| 1     | Start A at revision 17. Decline the native approval. | No exchange commits. The revision stays at 17 and A ends.               |
| 2     | Retry at revision 17. Leave the approval open.       | Go gives the retry a fresh ID, B.                                       |
| 3     | Deliver a delayed `Stop(A)`.                         | The host returns `false`. B remains active.                             |
| 4     | Deliver `Stop(B)`.                                   | The host returns `true` once. The pending approval cannot grant access. |

The old `Stop(revision)` interface could cancel B in step 3. The [regression test](../../internal/host/workspace_state_test.go) reproduces the ordering using an injected confirmation callback.

## Foreground channel

[Turn admission](../../internal/host/turn.go) checks the revision and captures the job. The [turn manager](../../internal/host/turn_manager.go) reserves a fresh random ID. The host publishes `started` on the existing [turn channel](../../apps/desktop/main.go) before requesting consent or launching a child. A failed send releases the reservation and leaves the draft uncommitted.

Each message below is a separate [`TurnEvent`](../../internal/host/turn_events.go). The example uses a shortened ID.

```json
[
  { "type": "started", "runId": "B" },
  { "type": "step", "runId": "B", "sequence": 1, "kind": "read", "status": "running" },
  { "type": "step", "runId": "B", "sequence": 1, "kind": "read", "status": "succeeded" }
]
```

- Go attaches `runId` after validating worker output. Only the host can publish `started`. The [generated client](../../apps/desktop/src/bindings.gen.ts) takes a string in `Desktop.stop(runId)`.
- The [WebView](../../apps/desktop/src/app/turn-stream.ts) remembers an early stop until the ID arrives. Closing that submission discards its intent. A late event or stop response cannot alter the next submission.
- The host accepts one matching stop while the attempt is active and unsealed. It rejects empty, stale, duplicate and sealed targets. The original `Desktop.turn` result determines the outcome.
- Step numbers identify rows within a turn. The host saves plain `Event` values in history. Run IDs stay out of worker requests, saved conversations and background tasks.

## Regression coverage

- [Host lifecycle tests](../../internal/host/workspace_state_test.go) cover a denied request followed by a retry, failed delivery, stopping during approval, and the interval between sealing and commit.
- [Stream tests](../../apps/desktop/src/app/turn-stream.test.ts) exercise early stops and late acknowledgements. They check that reused step numbers and stale text leave the current reply intact.
- The [WebView workflow](../../apps/desktop/workbench_e2e_test.go) presses Escape during a pending ACP approval and resends the restored draft. Run `bun run --filter desktop test:e2e` on an unlocked Mac.

## How Mako owns a run

The reference is [Mako at `246996e`](https://github.com/BiuBiuHu/mako/tree/246996edb060f913595d3843862d08374d5359a5). Its Rust runtime owns both the lifetime of a run and the loop that decides what the model sees next.

1. **Compose the agent.** [The CLI](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/apps/mako/src/main.rs#L206-L249) builds a model provider and wraps workspace tools with MCP and web tools. It supplies these through [`ModelProvider`](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-sdk/src/provider.rs#L190) and [`ToolExecutor`](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-sdk/src/tools.rs#L69). The loop can use different model backends without changing how a run is controlled.
2. **Reserve an attempt.** [`RuntimeHandle::start`](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/control.rs#L612-L720) rejects a busy or closed runtime, assigns a fresh `run_id`, installs a cancellation token and publishes `Started` before spawning execution. [Separate locks](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/control.rs#L30-L44) let callers inspect state or cancel while the agent waits on I/O.
3. **Drive the model.** [`Agent::model_loop`](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/agent.rs#L558-L690) checks context and step budgets, streams a completion and validates tool call IDs. It pairs calls with results and continues from the updated transcript. A final reply normally ends the run. Queued input and hooks can keep it going.
4. **Check decisions.** [Tool execution](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/agent.rs#L952-L1068) runs the pre-tool hook before preparing a change for review, so an input rewrite is visible to the approval path. Interactive [approvals](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/approvals.rs#L117-L244) match both `run_id` and `approval_id`. A one-shot channel returns the decision to one waiting call.
5. **Recover at a known boundary.** The [stream retry path](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/agent.rs#L903-L947) retries a typed stream interruption using the same input transcript. [Its test](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/tests/stream_resilience.rs#L80-L119) checks that a completed tool runs only once. When session storage is enabled, [saving](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/session.rs#L95-L156) validates call/result pairs, syncs a temporary file and replaces the session file.

[Cancellation](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/control.rs#L786-L814) signals the matching active run. The caller learns the final outcome from `Completed`, `Failed` or `Cancelled`. The runtime [updates its snapshot and broadcasts each event](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/control.rs#L109-L120) without waiting for a UI.

[`mako serve`](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/apps/mako/src/bridge.rs#L27-L86) exposes the same runtime over private JSON lines on stdio. The [CLI selects interactive approval](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/apps/mako/src/main.rs#L562-L575) when launched with `--ask-permissions`. A request ID correlates a command and its reply. Each [event](https://github.com/BiuBiuHu/mako/blob/246996edb060f913595d3843862d08374d5359a5/crates/mako-runtime/src/events.rs#L163-L212) carries a run ID and a sequence number. A lagging subscriber gets the latest snapshot. That recovers current status but cannot reconstruct every missed text delta.
