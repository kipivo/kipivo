# M6: ACP Multi-Agent Protocol, Streaming Timeline, Diff Review Upgrade, and Control Plane Debt Cleanup

> Prerequisites: M0–M5 (including TanStack Start and shadcn Base Nova) merged into `main` with `bun run check` all green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
> **Scope boundaries**:
>
> - Automated tests must never call real models or real Agent CLIs; always use `MockExecutor` and recorded ACP/event fixtures. Real Agents are for manual acceptance only.
> - Any change to Runner WS messages must update `packages/protocol/fixtures/ws-messages.json` in lockstep and pass both TS (Zod) and Rust (serde) bidirectional tests.
> - Preserve the local security boundary in [AGENTS.md](../../AGENTS.md): no executable fields added to `run.start`, check configs still read from `.kipivo.toml` at `base_sha`, and environment variables strictly allowlisted.

## 1. Objective

Elevate Kipivo from a "mock-proven Proof-of-Work skeleton" to **"genuinely useful, multi-agent capable, real-time visible, and low-overhead"**:

1. Introduce an **ACP (Agent Client Protocol)** executor adapter and streaming structured event reporting in `crates/runner`, unlocking mainstream local subscription Agents and keeping the timeline continuously updated during execution.
2. Upgrade `DiffReviewPane` (file-tree sidebar, per-file line diff stats, jump-to-file, syntax highlighting) and add a global `Cmd+K` command palette and Toast feedback.
3. Pay down two control-plane/daemon technical debts left from the first 5 milestones: add `run.cleanup` to eliminate `daemon.rs`'s 8-second idle reconnect, and eliminate `runner-gateway.ts`'s every-second full sweep.

## 2. Deliverables

### 2.1 Protocol and Control Plane Debt Cleanup (`packages/protocol` + `apps/api`)

- **Add `run.cleanup` message (`S -> R`)**:
  - Add `{ type: "run.cleanup", run_id }` in `packages/protocol/src/ws.ts`, updating `packages/protocol/fixtures/ws-messages.json`, `crates/runner` `serde` types, and bidirectional fixture tests in lockstep.
  - When a run enters a terminal state (`merged` / `rejected` / `failed` / `cancelled`) and its runner is online, proactively push `run.cleanup`; offline runners remain covered by `welcome.cleanup_run_ids` on reconnect.
- **Fix the every-second full sweep debt in `apps/api/src/runner-gateway.ts`** (see `AGENTS.md` code constraints):
  - Switch command dispatch to **on-demand targeted wakeup** (`wake(runnerId?)`): trigger dispatch/redelivery for the relevant runner only when a runner comes online, a run is created/rejected/cancelled/approved, or a run enters a terminal state freeing a slot — no longer scanning all connections every second.
  - Move global lost-runner and dispatch-timeout maintenance to a **low-frequency periodic task** (e.g., 15s–30s, configurable lower for tests) guarded by a Redis distributed lock so only one instance executes at a time in multi-instance deployments.
- **Standardize streaming event payload schemas** (`packages/protocol/src/run.ts`):
  - While staying compatible with existing `executor.started` / `executor.completed` / `check.started` / `check.completed`, standardize streaming step event types (such as `agent.message`, `agent.thought`, `tool.started`, `tool.completed`, `file.changed`) for unified rendering across Web / Desktop / Mobile.

### 2.2 Rust Runner: ACP Adapter and Streaming Events (`crates/runner`)

- **Streaming `AgentExecutor` capability**:
  - Extend `AgentExecutor::run` to accept an event callback/channel, appending structured step events to the local `Spool` in real time and triggering `Notify` for batched upload (reusing 100ms / 20-event batching + `ack` resume).
  - Upgrade `MockExecutor` in tandem to emit realistic streaming step events during execution (`agent.message`, `tool.started`, `tool.completed`, `file.changed`) for unit tests, smoke scripts, and E2E verification.
- **ACP (Agent Client Protocol) adapter** (isolated in `crates/runner/src/executor/acp.rs`):
  - Implement a stdio JSON-RPC ACP client capable of probing and launching ACP-compatible local Agents, mapping ACP streaming notifications into Kipivo structured events in real time while preserving process-group timeout termination and env-var allowlisting.
  - Write deterministic Rust unit tests using recorded JSON-RPC output (no real model calls).
- **Remove the 8-second idle reconnect in `daemon.rs`**:
  - Handle server-pushed `run.cleanup` in `crates/runner/src/daemon.rs` to immediately remove the corresponding worktree and local run records, removing the `CLEANUP_INTERVAL = 8s` proactive disconnect/reconnect loop.

### 2.3 Diff Review Upgrade and High-Frequency Interactions (`packages/ui` + `packages/blocks` + `apps/mobile`)

- **Diff parsing and rendering upgrade**:
  - Where a pure-TS Unified Diff parser (file list, per-file addition/deletion counts, hunk splitting) is shared between Web and Mobile, place it in existing `packages/protocol` following the three-layer boundary rules (or create a pure platform-agnostic package with rationale documented in `ARCHITECTURE.md`).
  - Upgrade `DiffReviewPane` (Web/Desktop):
    - Changed-file tree sidebar (showing per-file `+add / -del`, click-to-jump, and collapse/expand);
    - Syntax highlighting (lightweight client-side highlighter that preserves first-paint speed and paginated/on-demand rendering for large Diffs);
    - Preserve `headSha` verification, truncated-diff confirmation dialog, and retry actions for merge conflicts / dirty working trees.
- **Complete high-frequency interactions on shadcn Base Nova**:
  - Add `Command` (or command dialog) and `Toast` components in `packages/ui` as needed (zero `@radix-ui/*`, built on `@base-ui/react`).
  - Wire a global `Cmd+K` (`Ctrl+K` on Windows/Linux) command palette in `packages/blocks` (quick project switching, jump to awaiting-review runs, quick dispatch) and provide clear toast feedback on copy SHA / approve / reject / merge failure.
  - Upgrade `AgentTimeline` to render streaming event cards (distinguishing thoughts, tool calls, file changes, and check results, with collapsible long outputs).

## 3. Acceptance Criteria

1. `packages/protocol/fixtures/ws-messages.json` includes `run.cleanup` and streaming event fixtures, with both TS (Zod) and Rust (serde) bidirectional tests passing.
2. `apps/api` unit tests cover: targeted wakeup dispatch, online `run.cleanup` push and offline `welcome` fallback, and single-instance lock for the low-frequency maintenance job.
3. `crates/runner` unit tests cover: ACP adapter parsing recorded streams into structured events, worktree cleanup on `run.cleanup`, and removal of the 8-second idle reconnect.
4. `bun run check`, `bunx turbo run typecheck build`, `bun run scripts/smoke-runner.ts`, and `bun run test:e2e` (all 3 Playwright golden paths) all pass.
5. `apps/web` and `apps/desktop` production builds have zero Story CSS leakage, and the Web public landing page does not import `blocks` or `client`.
