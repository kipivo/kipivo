# M17B: Non-Blocking Multi-Subagents, Inline Diff Review Comments & One-Click AI Conflict Resolution

> **Execution Order**: Wave 2 · #2 (immediately after M17A).
> **Prerequisites**: M17A is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md) and [ARCHITECTURE.md](../../ARCHITECTURE.md) before starting.
>
> **Security & Protocol Guardrails**:
>
> - Local security boundary remains unchanged: `run.start` and `run.merge` must never carry shell commands, environment variables, or paths; merge strategies are restricted to the protocol enum `squash | rebase | merge`.
> - Before modifying `run.merge` protocol fields, update [ARCHITECTURE.md](../../ARCHITECTURE.md) first, sync `packages/protocol/fixtures/ws-messages.json`, and pass bidirectional TS (Zod) + Rust (serde) tests.
> - Subagents strictly inherit the parent Bot's Workspace permissions, budget caps, and approval policies; spawning subtasks must never bypass approvals or widen access boundaries.
> - Any child Run produced by one-click AI conflict resolution must return to `awaiting_review` for human approval upon completion and **must never auto-merge**.

## 1. Goals

Refine Kipivo's most differentiated Proof-of-Work loop ("**Dispatch → Granular Review → Reject & Iterate → Safe Merge**"): enable parent Bots to spawn multiple non-blocking Subagents in parallel (serving as a natural solution for multi-repo coordination), support line-range inline comments bundled into rejections, and add `squash / rebase / merge` strategies plus one-click AI conflict mediation.

## 2. Deliverables (Implementation Details)

### 2.1 Non-Blocking Multi-Subagent Collaboration & Per-Turn Agent Override (`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`)

- **Schema (`apps/api/src/db/schema/runs.ts`, migration via `db:generate`)**:
  - Add optional `parentMessageId: uuid` (pointing to the parent Bot thread message/turn that triggered the spawn) and `subagentLabel: text` to `runs`.
- **`BotRuntime` tool extension (`apps/api/src/agent/`)**:
  - Add `spawn_subagent({ title, prompt, projectId?, executor?, model?, label? })`:
    - Verify `projectId` belongs to the same Workspace, and enforce the current Bot's approval policy and budget circuit breaker;
    - Asynchronously create and dispatch a child Task/Run and immediately return `runId` to the parent thread, **never blocking the user from sending further messages** (and supporting parallel child Runs across different projects to handle cross-repo work without breaking the `1 Run = 1 Repo` invariant);
    - When a child Run enters a terminal state, verify whether the parent Bot conversation has been superseded by a new user instruction or explicitly cancelled (via turn/message version or status check); if still active, inject the result summary back into the parent thread as a structured callback card.
- **Cross-agent per-turn handoff**:
  - Add optional per-turn override fields `executor` and `model` to `messages.send` (validating length and allowed values);
  - Display the actual `executor` / `model` and `subagentLabel` used for each turn clearly in `AgentTimeline` and message/Run cards.

### 2.2 Inline Diff Review Comments on Rejection (`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`)

- **Schema (`apps/api/src/db/schema/runs.ts` + `db:generate`)**:
  - Add table `run_review_comments`: `id (uuidv7), run_id, author_user_id, file_path, line_start, line_end, side ('old' | 'new'), body, created_at` (with an index on `run_id` and a CHECK constraint `line_start > 0 and line_end >= line_start`).
- **oRPC extensions (`packages/protocol/src/rpc.ts`)**:
  - Extend `runs.reject` with optional `inlineComments: z.array(reviewCommentInput).max(50).optional()`;
  - Add `runs.listReviewComments({ runId })` for reviewing historical Run audit records.
- **Transaction logic (`apps/api/src/runs.ts`)**:
  - On rejection, within a single transaction: insert `run_review_comments`, transition the current Run via `transitionRun(awaiting_review → rejected)`, and format the overall `feedback` together with structured `file_path:line_start-line_end (side)` inline comments into the child Run's `feedback` field (reusing the existing `run.start.feedback` channel without breaking the WS protocol security boundary).
- **UI**:
  - `packages/blocks/src/review/` (supporting both Unified and Split views): click line numbers or select line ranges to draft inline comments, view/edit/delete drafts, and submit them together via "Reject & Request Changes";
  - `apps/mobile` Run Diff screen: support quickly attaching per-file line-range comments when rejecting.

### 2.3 Multiple Merge Strategies & One-Click AI Conflict Resolution (`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks` + `apps/mobile`)

- **Schema & protocol**:
  - Add `merge_strategy` (enum `'squash' | 'rebase' | 'merge'`, default `'squash'`) to `projects`, configurable via `projects.create` and a new `projects.update`;
  - `packages/protocol/src/ws.ts`: add optional `merge_strategies?: true` to `hello.capabilities`; add optional `strategy?: 'squash' | 'rebase' | 'merge'` to `run.merge` (defaulting to `'squash'` for compatibility with older Runners; sync `fixtures/ws-messages.json`);
  - `crates/runner/src/git/`: implement `squash`, `rebase`, and `merge` strategies while continuing to enforce `head_sha` match, clean main checkout, and being on `default_branch`; on conflict, abort the merge/rebase, restore the main checkout cleanly, and return `merge.conflict`.
- **One-click AI conflict resolution**:
  - Add oRPC `runs.resolveConflict({ runId })`:
    - Verify ownership and confirm the target Run is in `awaiting_review` with `errorCode === "merge_conflict"`;
    - Create a new `queued` Run under the same Task with `parent_run_id = runId`, carrying structured feedback instructing the agent to resolve conflicts against the latest `default_branch` and re-run all `.kipivo.toml` checks;
    - Upon completion, the child Run enters `awaiting_review` for human approval (never auto-merged).
  - Highlight a "Resolve Conflict with AI" button in Web/Desktop `DiffReviewPane` and Mobile Run details whenever `merge_conflict` occurs.

## 3. Acceptance Criteria

1. `ARCHITECTURE.md` is updated with merge strategies and new WS protocol fields.
2. `packages/protocol/fixtures/ws-messages.json` covers `run.merge.strategy` and `capabilities.merge_strategies`, and bidirectional TS (Zod) + Rust (serde) tests are green.
3. `crates/runner` integration tests cover clean merges under `squash` / `rebase` / `merge`, as well as aborting and restoring cleanly with `merge_conflict` on conflict.
4. `apps/api` unit tests cover:
   - Parallel Subagent spawning, cross-workspace project authorization rejection, budget/approval policy inheritance, and discarding stale child results after cancellation;
   - Persisting inline comments in `runs.reject`, assembling child Run `feedback` in the same transaction, and permission isolation in `listReviewComments`;
   - Rejecting `runs.resolveConflict` outside `merge_conflict`, and generating a child Run without auto-merging when valid.
5. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
