# M17A: Flexible Local Delivery (Auto-Complete on No-Op / Keep Local Branch), Isolated Checkpoint Restore & Timeline Polish

> **Execution Order**: Wave 2 · #1 (immediately after M16C / Wave 1).
> **Prerequisites**: M16C is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), `packages/protocol/src/run.ts`, and `apps/api/src/runners/runner-messages.ts` before starting.
>
> **Security & Protocol Guardrails**:
>
> - This milestone extends the `runs` state machine and the Runner WS protocol (Checkpoints). **Before modifying code, update [ARCHITECTURE.md](../../ARCHITECTURE.md)** state machine and protocol tables first.
> - Any change to Runner WS messages must be synced to `packages/protocol/fixtures/ws-messages.json` and pass bidirectional TS (Zod) and Rust (serde) tests; maintain backward compatibility with older Runners via `hello.capabilities.checkpoints`.
> - **`S → R` commands must never carry credentials, shell commands, environment variables, or local paths**.
> - This milestone **does not include** GitHub Push / auto-PR creation (moved to [backlog-rfcs.md](../backlog-rfcs.md) as a future RFC); all delivery revolves around local isolated Worktrees and Git branches with zero external GitHub App setup overhead.
> - Never guess whether to skip review from prompt text: auto-transition to `completed` **only when** the control plane has persisted both `diff` and `checks` artifacts and objectively verified `diff.content.trim() === ""` and `diff.truncated === false`; any non-empty diff or `diff.truncated === true` must continue to enter `awaiting_review`.
> - All `runs` state transitions must go through `apps/api` `transitionRun()`, and all schema changes must generate migrations via `bun --filter @kipivo/api db:generate`.
> - Timeline Markdown rendering must reuse the safe `packages/blocks/src/bots/markdown.tsx` component (protocol allowlist, raw HTML escaping, no `dangerouslySetInnerHTML`); `apps/mobile` must never import `@kipivo/ui` / `@kipivo/blocks`.

## 1. Goals

Polish Kipivo's local Git Worktree delivery loop to a high standard:

1. **Auto-complete on zero code changes (`completed` terminal state)**: read-only Q&A, research, and inspection tasks no longer stall in "Awaiting Review" or display meaningless "Approve & Merge" buttons;
2. **Keep local branch delivery (`keep_branch`)**: when code changes exist, in addition to the default "Merge to local default branch", let users choose "Keep local branch & complete" in one click—leaving `default_branch` untouched and creating no PR, so they can check it out in their IDE for manual edits or parallel experiments;
3. **Hidden Git Ref Checkpoint isolated restore**: record a hidden checkpoint for every Run producing code commits and allow restoring it to an isolated branch and worktree for inspection without ever mutating the main checkout or default branch;
4. **Run timeline readability polish**: render safe Markdown code blocks (with copy buttons) and eliminate duplicate display when the final agent message repeats the completion summary.

## 2. Deliverables (Implementation Details)

### 2.1 `runs` State Machine & Schema Extensions (`packages/protocol` + `apps/api` + `packages/i18n`)

- **Explicit state machine definition (`packages/protocol/src/run.ts` + `ARCHITECTURE.md`)**:
  - Add terminal state `'completed'` to `runStatus`:
    - Valid transitions: `running → completed` (auto-complete with no code changes), `awaiting_review → completed` (user reviews and chooses `deliveryMode: "keep_branch"` to finish while keeping the local branch);
    - `completed` is terminal (`isTerminal("completed") === true`); upon entering it, the Runner uses existing terminal cleanup (`run.cleanup` / `welcome.cleanup_run_ids`) to remove the isolated Worktree while **preserving the local Git branch** (`runs.branch`) and hidden Checkpoint ref;
  - Add `checkpoint_invalid` and `checkpoint_failed` to `errorCode` (synced to `packages/i18n/src/errors.ts` and `en.json` / `zh.json`).
- **Schema (`apps/api/src/db/schema/runs.ts`, migration via `db:generate`)**:
  - Add to `runs`:
    - `deliveryMode` (enum `'squash' | 'keep_branch'`, default `'squash'`)
    - `checkpointSha: text` (hidden checkpoint commit SHA reported by Runner whenever a Run produces a valid `head_sha`)
- **Objective branching for no-op runs (`apps/api/src/runners/runner-messages.ts`)**:
  - Upon receiving `run.finished(ok)` and confirming both `diff` and `checks` artifacts are persisted, inspect `diff`'s `content` and `truncated`:
    - If `diff.truncated === false && diff.content.trim() === ""` → `transitionRun(tx, run.id, "running", "completed", patch, collect)`;
    - Otherwise → preserve existing path `transitionRun(tx, run.id, "running", "awaiting_review", patch, collect)`.
  - Entering `completed` with no diff **must never create** a `merge_diff` approval record or increment pending-approval badges, and sends a lightweight "Task completed" push notification; if `.kipivo.toml` checks failed, continue displaying the failure faithfully in the checks section.
- **Keep-local-branch delivery & follow-up escape hatch (`apps/api/src/runs.ts` + `apps/api/src/bots/bot-approvals.ts`)**:
  - Extend `runs.approve` with optional `deliveryMode: z.enum(["squash", "keep_branch"]).default("squash")`:
    - When `"keep_branch"` is chosen, still enforce `headSha` matching, truncation double-confirmation, and existing approval policies; inside a single transaction, call `transitionRun(tx, run.id, "awaiting_review", "completed", { deliveryMode: "keep_branch" })`, close the pending `merge_diff` approval, and trigger terminal worktree cleanup **without dispatching `run.merge`**, preserving the local branch `runs.branch`;
  - Any `completed` Run (whether no-op or `keep_branch`) supports follow-up / rerun with feedback (creating a new `queued` child Run under the same Task with `parent_run_id = runId` + `feedback`).

### 2.2 Hidden Git Ref Checkpoints & Isolated Safe Restore (`packages/protocol` + `crates/runner` + `apps/api`)

- **Capability negotiation & WS messages (`packages/protocol/src/ws.ts` + `crates/runner/src/wire.rs` + `fixtures/ws-messages.json`)**:
  - Add optional boolean flag to `hello.capabilities`: `checkpoints?: true`;
  - Add optional `checkpoint_sha?: sha` to `R → S` `run.finished(ok)`;
  - Add `S → R` `run.restore_checkpoint { run_id, target_sha }` (sent only to Runners advertising `checkpoints: true`);
  - Add `R → S` `checkpoint.restored { run_id, restored_sha, branch }` / `checkpoint.failed { run_id, error_code }`.
- **Runner (`crates/runner/src/git/`)**:
  - After each execution producing a valid `head_sha`, write hidden ref `refs/kipivo/checkpoints/<run_id>` pointing to that commit (avoiding clutter on user-visible branches) and report `checkpoint_sha` in `run.finished(ok)`.
  - Upon receiving `run.restore_checkpoint { run_id, target_sha }`:
    - Verify `refs/kipivo/checkpoints/<run_id>` exists and points to `target_sha` (preventing arbitrary SHA overwrite);
    - **Never modify the `local_path` main checkout or `default_branch`**; instead create an isolated restore branch (e.g., `kipivo/restore/<run_id>-<suffix>`) and corresponding isolated Worktree at that snapshot, returning `checkpoint.restored { run_id, restored_sha, branch }` (or `checkpoint.failed` on error).
- **Control-plane oRPC**:
  - Add `runs.restoreCheckpoint({ runId })`: verify Workspace ownership, ensure no concurrent active Run (`dispatching` / `running` / `merging`) exists for that Bot/Project, dispatch the command, and upon completion append a system restore record card to the Bot thread (displaying the restore branch name and `restored_sha` for inspection).

### 2.3 Cross-Platform Delivery UI & Timeline Markdown Polish (`packages/blocks` + `apps/mobile`)

- **Review & delivery pane (`packages/blocks/src/review/diff-review-pane.tsx` + `apps/mobile/src/app/runs/[runId].tsx` + `apps/mobile/src/run-status.tsx`)**:
  - In `awaiting_review`, present two clear delivery actions: **"Approve & Merge Locally (Default)"** and **"Keep Local Branch"** (`keep_branch`), plus **"Reject"**;
  - In `completed`:
    - No-op completion: top badge displays "Completed (No Code Changes)", merge buttons are hidden, final response summary renders via safe Markdown, and a "Continue Follow-Up / Request Changes" entry is shown;
    - `keep_branch` completion: shows a "Local Branch Kept" badge, branch name (`run.branch`), a one-click copy `git checkout <branch>` button (reusing `HostProvider.copyText`), and a "Follow Up on This Branch" entry;
  - Historical completed Runs with a `checkpointSha` expose a "Restore to Isolated Branch" action with confirmation; verify that the Mobile "Tasks" tab's pinned "Pending Approvals" section excludes `completed` Runs.
- **Run timeline polish (`packages/blocks/src/timeline/timeline-event.tsx` & `agent-timeline.tsx`)**:
  - Route `agent.message` content and executor completion summaries through `packages/blocks/src/bots/markdown.tsx` (with fenced code block language tags, copy buttons, horizontal scrolling for GFM tables, and unsafe link / raw HTML sanitization);
  - When the completion step's `summary` matches (after normalization, or as a prefix/full containment of) the last `agent.message` in the timeline, render only metadata (status, duration, commit SHA) on the completion card rather than repeating the entire prose body.

## 3. Acceptance Criteria

1. `ARCHITECTURE.md` state machine and Runner WS protocol tables are updated with the `completed` terminal state, `keep_branch` delivery mode, and Checkpoint messages.
2. `packages/protocol/fixtures/ws-messages.json` covers all new Checkpoint WS messages, bidirectional TS (Zod) and Rust (serde) contract tests are green, and `packages/protocol` state transition unit tests cover `running → completed`, `awaiting_review → completed`, and immutability of terminal `completed`.
3. `crates/runner` integration tests cover hidden ref `refs/kipivo/checkpoints/<run_id>` creation, invalid SHA rejection, and restoration to an isolated branch/worktree leaving the main checkout and `default_branch` untouched.
4. `apps/api` unit tests cover:
   - Empty `diff` (`truncated: false`) auto-transitioning to `completed`, skipping `merge_diff` approval creation, triggering Worktree cleanup, and rejecting `runs.approve`;
   - Non-empty `diff` or `truncated: true` entering `awaiting_review` as usual;
   - `runs.approve({ deliveryMode: "keep_branch", headSha })` verifying `headSha` and truncation confirmation, transitioning directly to `completed` without dispatching `run.merge`, closing approvals, and triggering cleanup;
   - Follow-up with feedback from `completed` creating a child Run properly;
   - Rejecting `runs.restoreCheckpoint` while an active Run exists.
5. `packages/blocks` unit tests cover `DiffReviewPane` rendering and button visibility in no-op `completed` and `keep_branch` states, plus `AgentTimeline` Markdown rendering, unsafe link blocking, and duplicate summary deduplication.
6. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
