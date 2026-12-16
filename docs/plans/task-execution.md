# Delivery plan for durable tasks, artifacts and checkpoints

**Next · 2026-12-16 · Reviewed through `39d0b4a`** · [Architecture and schema](../task-execution.md) · [Local verification](../verification/task-execution.md) · [User guide](../parallel.md)

A user can finish missing steps of a saved text plan or edit the plan and rerun only affected work. The next proposal lets a user find a task across conversations, inspect its execution and compare attempts without losing the active branch or draft.

[Delivery order](#delivery-order) · [First six PRs](#first-six-prs) · [Acceptance cases](#acceptance-cases) · [Replay qualification](#replay-qualification) · [Task Center](#task-center) · [Later phases](#later-phases)

## Delivery order

| Phase                          | Status                                    | Decision and exit criterion                                                                                                                   |
| ------------------------------ | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–1 · Baseline and persistence | Implemented                               | [ADR 0010](../adr/0010-durable-plan-tasks.md). A committed sibling result survives a crash. Startup sends zero requests.                      |
| 2–3 · Resume and desktop       | Implemented                               | Review missing work in the original conversation. Keep earlier answers, uncertain calls and cumulative spending across attempts.              |
| 4 · Replay edits               | Implemented with open qualification cases | [ADR 0011](../adr/0011-plan-replay.md). Editing B reruns B and C. Deleting B and removing its edge reruns only C.                             |
| Task Center and run inspection | Proposed next                             | [ADR 0012](../adr/0012-workspace-task-center.md). Find tasks, inspect traces and compare attempts. Review actions in the source conversation. |
| 5 · Publish and schedule       | Proposed                                  | Decide retention and revocation before sharing a saved copy. Budget each occurrence independently.                                            |
| 6 · Tools and handoffs         | Proposed                                  | Decide how to prove an operation's outcome before recovering external effects.                                                                |

The first six work packages below record the original scope against `5e42152`. The reliability fixes in `17b7d07` cover settlement failures, cancellation at worker handoff, history validation, budget checks and delayed receipts. Replay landed in `561afff`. The event refresh work in `39d0b4a` covers the schedule panel and automation inbox. Interactive task history still opens within a conversation.

## First six PRs

### PR 1 · Establish the failure baseline

- Extend `parallelAdapter` in the [parallel tests](../../internal/agent/work_test.go). Use channel barriers to hold B while A and D finish and C waits. Count real adapter dispatches by step. Retain only synthetic labels, sequence numbers and counts in diagnostics.
- Capture four existing behaviors. A partial answer can produce a completed run. Manually checked steps supply no text. A failed prerequisite blocks only its dependents. Event replay never starts generation. Preserve the [worker loss](../../internal/agent/execute_test.go), [run recovery](../../internal/agent/runner_test.go) and [Pi projection](../../internal/agent/policy_test.go) tests.
- Test graceful `Shutdown` and abrupt process loss separately. Start a disposable child with a temporary profile, wait for a commit signal and terminate only that child. Bound the wait and collect the child on failure. Closing a window can leave the owner running.
- Record the current request counts, last sequence, answer presence and terminal status. Add expectations for new behavior with the corresponding implementation.

### PR 2 · Persist task identity

- Append the [four task tables](../task-execution.md#sqlite-schema) to [schema.go](../../internal/storage/sqlite/schema.go). Advance `CurrentSchemaVersion`. Add `internal/storage/tasks.go` and `internal/storage/sqlite/tasks.go`. Expose the repository on both [Store and Tx](../../internal/storage/store.go) and update test doubles.
- Create tasks only for interactive sends with `Work.Mode == "plan"`. Use [`runAdmitter.admit`](../../internal/agent/runner.go) and `loadWork`. Write the task and first attempt after the user message and run in the same transaction. Roll back everything on failure. Preserve request deduplication.
- Implement list, attempt detail and paged artifact reads. Validate conversation ownership. Keep historical runs without task rows. Make the active-run check and conversation deletion atomic, including bulk deletion.
- Exercise an empty store, a populated v16 profile, failed migration, second open, a newer unsupported version, read-only CLI status and deletion. Delete a referenced model call alone and verify rejection with the checkpoint and charge intact. Delete the conversation in a single statement and verify both cascades. Require zero rows from `PRAGMA foreign_key_check`.
- Enable task writes only in internal tests until PR 3 lands. Ship the migration with its recovery logic.

### PR 3 · Commit each result and recover on open

- Strengthen [`workPlan.validate`](../../internal/agent/work.go) for plans. Require all effective dependencies and a one-to-one mapping between positions and stable step IDs. Persist the validated graph and pending rows together. Keep [Pi scheduling](../../tools/pi-parallel.ts) and the existing `policyPlan` projection.
- Split dispatch from completion in [model_calls.go](../../internal/agent/model_calls.go) and the [SQLite call repository](../../internal/storage/sqlite/context.go). Commit each reservation with `StartCall`. Commit `EndCall` with its step result. Map each `work_…` branch to at most one model call.
- Commit T3 in the [wave owner](../../internal/agent/wave.go). A failed commit must stop dependent dispatch and suppress success notifications. Preserve output order and unrelated execution modes. Separate [transactional event writes](../../internal/agent/execute.go) from notifications.
- Reconcile leftover steps in [run recovery](../../internal/agent/lifecycle.go). Exercise the [workspace startup order](../../apps/desktop/workspace.go) twice. Assert zero outbound calls and one terminal event per interrupted run.
- Demonstrate a crash immediately after A commits. Reopen and read A's exact text. Keep the resume action hidden.

### PR 4 · Resume the pinned plan

- Add `task_resume.go` with `PreviewTaskResume` and `ResumeTask`. Reuse admission checks while keeping ordinary send and regenerate semantics intact. Validate the owner, conversation, selected path, input, Bot, plan, destinations, graph, artifacts and latest attempt.
- Bind confirmation to the reviewed preview. Cover lost responses, changed inputs under the same request ID, concurrent IDs, expired review and revoked access. Inherit verified rows at admission. Pass the attempt and previous spending into [`runLaunch`](../../internal/agent/runner.go).
- Populate `answers` in dependency order after verification. Preserve original positions in the combined answer. If all steps survived, assemble the report locally. Treat missing provenance as an error. Never reconstruct step results from Markdown.
- Initialize [budget accounting](../../internal/agent/capacity.go) from prior attempts. Test refunds before dispatch, actual usage, retained reservations, insufficient funds, repeated resumes and unlimited runs. Reuse emits no new `run.usage`.
- Preserve the original input, answers, events and draft. If the user changes branches during execution, save the new sibling without moving their selection.

### PR 5 · Expose the workflow on desktop

- Add the [five original Chat methods](../task-execution.md#desktop-contract) in [task_bridge.go](../../apps/desktop/task_bridge.go). Exercise the [session gate](../../apps/desktop/session_gate.go) and [daemon](../../apps/desktop/daemon.go), including direct RPC calls and oversized arguments. Run `bun run generate` from the root and inspect the generated diff.
- Extend the [task panel](../../apps/desktop/src/features/chat/task-panel.tsx), [parallel dialog](../../apps/desktop/src/features/chat/parallel-dialog.tsx), [gateway](../../apps/desktop/src/features/chat/bridge.ts) and [call details](../../apps/desktop/src/features/chat/model-calls.tsx). Add `task-history.tsx`, `task-resume-dialog.tsx` and `useTaskDetail.ts` within the existing chat feature.
- Show saved, reused, failed, blocked, uncertain and stopped work. Explain unavailable actions. Inspecting a previous version must leave the selection unchanged. Offer an explicit return to the task branch. Include attempts with no assistant message.
- Drive task detail from the shared run subscription, with no separate polling timer. Disable repeated submissions and preserve the request ID after a lost response. Test late responses, sign-out, event gaps, terminal refresh, browser fallback, text pagination, keyboard confirmation and cancellation. Enforce all checks in Go.

### PR 6 · Qualify the release

Run the matrix below in process, through the optional daemon and in a local packaged build. Record evidence per surface and commit using the [verification guide](../verification.md). Update [runtime](../runtime.md), [storage](../storage.md), [parallel tasks](../parallel.md), [interactions](../interactions.md), the [roadmap](../../ROADMAP.md) and ADR status only after qualification.

Document local retention, deletion, budget scope and remaining limitations. Keep automatic retries, cloud sync, CLI approval, scheduled continuation and cross-Bot disclosure outside this release. The daemon stays optional.

## Acceptance cases

Use the [four-step fixture](../task-execution.md#user-experience). A, B and D are independent. C needs both A and B. Each vector `[A,B,C,D]` counts **new model dispatches for that action**, including failed calls. Reuse, local budget rejection and report assembly count as zero. Use synthetic data and a controlled adapter or local server.

| ID  | Action or fault                                                                                                  | Required result                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| T01 | Vary completion order for A, B and D.                                                                            | `[1,1,1,1]`. C sees only A and B as inputs from other steps. Report order is A, B, C, D.                                                     |
| T02 | B receives a definite rate limit.                                                                                | `[1,1,0,1]`. A and D remain readable. C is blocked. The task shows partial progress even if the run completed.                               |
| T03 | Resume T02 with B available.                                                                                     | `[0,1,1,0]`. C receives original A and new B. Two runs, five calls, four step artifacts and two report references remain.                    |
| T04 | Exit after T2a before any `StartCall`.                                                                           | Reopen with zero calls and no prior reservation. Confirm to send `[1,1,1,1]`.                                                                |
| T05 | Commit A and D. Kill the owner after B crosses T2b but before B commits T3.                                      | Reopen and dismiss review with zero calls. B remains uncertain. Confirm B separately to send `[0,1,1,0]`.                                    |
| T06 | Exit again after accepting T05 but before dispatching B.                                                         | Inherited results survive. B still requires review. No dispatch until confirmed again.                                                       |
| T07 | Exit after the last T3 or after T4, before T5.                                                                   | Report assembly requires zero model calls. Preserve any interrupted answer and create a new sibling.                                         |
| T08 | Fail the event write after inserting a step body.                                                                | Roll back T3. C receives no request. Reopen with an uncertain call and no false completion event.                                            |
| T09 | Lose the resume response. Retry the same ID, change confirmations under it, then race two valid IDs.             | Same input returns the existing run. Conflicts or busy errors prevent duplicates. Total new calls stay `[0,1,1,0]` for T02.                  |
| T10 | Change branch, plan, Bot revision, endpoint or graph. Recreate a provider with the same ID.                      | Reject stale review with zero calls. Never switch recipients or silently rerun all steps.                                                    |
| T11 | Switch branches during resume while a draft exists.                                                              | Save a sibling under the original input. Preserve the new selection, draft and old report.                                                   |
| T12 | Cancel B, stop the root or stop in the last `message.appended` callback.                                         | A late success cannot overwrite an accepted stop. Keep committed results. Review uncertain outcomes separately.                              |
| T13 | Set a cap of 20,000. A and D use 2,000 each. Unknown B reserves 2,000.                                           | 14,000 remain. A new B uses 3,000 and C uses 4,000, leaving 7,000. Repeated confirmation cannot reset the cap. Reject unaffordable dispatch. |
| T14 | Substitute another account, conversation, task or step. Corrupt a body or lower Pi's dependency threshold.       | Reject the invalid input. C receives no request. No foreign content appears in UI or logs.                                                   |
| T15 | Open a legacy run, a plan without IDs and a plan with A checked manually.                                        | No resume for legacy runs. Require valid IDs. Skip checked A and supply only B to C.                                                         |
| T16 | Reopen twice, lose the final wakeup, duplicate an event, deliver a stale response or reconnect to a live daemon. | Recovery sends zero requests. Sequences remain contiguous with one terminal event. A live daemon retains ownership.                          |
| T17 | Reject deletion of a referenced call. Race conversation deletion with resume. Bulk delete after completion.      | Protect active work. Remove idle tasks, attempts, artifacts, checkpoints, calls, messages and FTS entries. Other conversations survive.      |
| T18 | Run 16 steps, test the 128 KiB limit and paginate multibyte text.                                                | Read valid bodies without corruption. Oversized results cannot be reused. List and new event fields omit bodies.                             |
| T19 | Exercise regeneration, comparison, synthesis, tools, delegation and schedule retries.                            | Preserve previous dispatch counts, approvals, cancellation, budgets and results. No spurious tasks.                                          |

### Test placement

| Layer        | Location                                                                                                            | Coverage                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| SQLite       | `internal/storage/sqlite/tasks_test.go` and [store tests](../../internal/storage/sqlite/store_test.go)              | Migration, conditional updates, constraints, rollback and cascades      |
| Go execution | `internal/agent/task_resume_test.go`, `task_checkpoint_test.go` and [work tests](../../internal/agent/work_test.go) | T01–T15 and T19 with real temporary stores                              |
| Pi           | [Scheduler tests](../../tools/pi-parallel.test.ts) and [projection tests](../../internal/agent/policy_test.go)      | Routes, thresholds, malformed graphs and private fields                 |
| Bridge       | `apps/desktop/task_bridge_test.go` and [daemon tests](../../apps/desktop/daemon_test.go)                            | T09, T14 and T16–T18 over both transports                               |
| Desktop      | `apps/desktop/src/features/chat/__tests__/` and [E2E journeys](../e2e.md)                                           | Review, recovery, keyboard, empty answers, branch and account isolation |

Run the implementation checks from the repository root. Generate bindings after signature changes and review generated files with the source changes.

```sh
bun run agent:check --plan
bun run build:pi
go test -count=1 ./internal/storage/sqlite ./internal/agent ./apps/desktop
go test -race -count=1 ./internal/agent ./internal/storage/sqlite
go test ./...
go vet ./...
bun run generate
bun run agent:check
bun run build:web
bun run check
```

Run `bun run dev:web` and `bun run dev` separately. Stop both before opening a local `bun run build` artifact. Use isolated Next profiles. Keep Canary and live credentials out of the offline checks.

For a separate [live plan check](../verification/task-execution.md#live-plan-check), configure the [model test environment](../../README.md#pi-skills-plugins-and-background-tasks) and run `bun run test:model:tasks`. This opt-in check uses a temporary Next workspace and an in-memory credential. A full pass makes seven billable requests. It covers parallel dispatch, process loss before T3, acknowledged resume, R01 and token accounting.

## Rollout and rollback

- **Correctness.** Pass T01–T19. Run T05, T08, T09 and T12 at least 20 times each with deterministic barriers. Require zero duplicate successful dispatches, unconfirmed retries, wrong recipients, orphaned artifacts or duplicate terminal events. Record OS, build, revision, fault point, counts and redacted states.
- **Performance.** On the same machine compare an empty baseline, a normal four-step plan, 16 near-limit steps and 1,000 historical tasks. Measure p50 and p95 workspace open, first list page, T3 commit and preview latency plus database and WAL growth. Initial targets are 100 ms p95 for 20 headers and 50 ms p95 for a typical T3 commit. Validate these targets against hardware and cold and warm samples. Investigate body loading and transaction scope first.
- **Enablement.** Qualify development builds first. Keep the [creation switch](../runtime.md#durable-plan-attempts) separate from the shared resume and replay switch. Preserve historical reads and startup reconciliation. Suspend both continuation actions on duplicate dispatch, unauthorized access, double charging or inconsistent data.
- **Migration failure.** Roll back the transaction and preserve the old database and user version. After a successful upgrade, ship a compatible fix with new writes disabled if necessary. Older binaries reject higher schema versions. Never lower the version manually. Preserve the full current profile before restoring a backup and disclose which later data would be lost.
- **Privacy.** Use synthetic profiles. Keep inputs, bodies, paths, keys and raw requests out of measurements.

## Replay qualification

[ADR 0011](../adr/0011-plan-replay.md) defines the operation. The [recorded checks](../verification/task-execution.md#replay-verification) use [Go fixtures](../../internal/agent/task_replay_test.go), [SQLite upgrades](../../internal/storage/sqlite/tasks_test.go), the [Chat bridge](../../apps/desktop/task_bridge_test.go) and [Playwright](../../e2e/desktop.spec.ts). The vectors retain the original step identities even after deletion.

| Case                               | Status           | Required outcome                                                                                                                                                                |
| ---------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 · Edit B                       | Verified locally | `[0,1,1,0]`. Keep A and D. Retry the same request ID without another call. Resolve the revised plan on the new sibling.                                                         |
| R02 · Delete B                     | Verified locally | `[0,0,1,0]` after dropping B from C's dependencies. Keep the old B artifact tied to its original producer.                                                                      |
| R03 · Change goal                  | Verified locally | Reject replay. Start a new task for the new goal.                                                                                                                               |
| R04 · Upgrade v17                  | Verified locally | Preserve attempts, artifacts and checkpoints. Enable `replay` in v18 and verify foreign keys.                                                                                   |
| R05 · Resume a rate-limited replay | Verified locally | Persist `start → replay → resume`. Keep the replay plan, retry only the missing work and retain the earlier attempt labels.                                                     |
| R06 · Move, insert or check a step | Open             | Compare effective inputs, dependencies and routing. Recompute affected descendants even if a new response matches old text.                                                     |
| R07 · Branch and restore           | Open             | Exercise older, sibling and unrelated same-goal revisions. Specify and verify the allowed parent chain before promising descendant-only replay.                                 |
| R08 · Interrupt or race a replay   | Open             | Verify a second crash, competing confirmations, stale selection, uncertain calls, a deleted step with prior spending and exhausted budgets over the daemon and packaged client. |

## Task Center

[ADR 0012](../adr/0012-workspace-task-center.md) proposes the following P0 increments. Keep the existing per-conversation methods and automation inbox available throughout. The [P0–P3 priorities](../adr/0012-workspace-task-center.md#delivery-order) order new decisions while the numbered phases above retain their original acceptance cases.

1. **Workspace list.** Add a bounded, cursor-paged Go query and a session-gated read method. Project the latest attempt per task across the mounted profile. Include conversation and Bot identity, progress, risk and budget. Test empty profiles, equal timestamps, tasks without assistant messages, bulk deletion and account switches. Measure the first 20 rows against 1,000 tasks using the [list latency target](#rollout-and-rollback).
2. **Discovery and navigation.** Group active work, items to review and finished reports. Resolve a selected task through its owning conversation. Inspecting a result must preserve the branch and draft. Reconcile missed events on focus and reconnect. Discard responses from a previous workspace.
3. **Actions.** Cancel only the displayed run. Open a fresh resume or replay review using the current selection revision. Require one accepted attempt after duplicate clicks or a lost receipt. Test an outdated list row against a newer attempt and verify zero unintended dispatches in embedded and daemon modes.
4. **Run Explorer and Trace.** Show the pinned DAG, ordered events, model calls, decisions, checkpoints and original producers for one attempt. Interrupt a parallel wave, reopen twice and verify that a sequence gap remains visible until reconciled. A missing result or receipt must never appear as a completed step.
5. **Compare.** Select two terminal attempts of the same task. Verify R01, R02 and R05 by stable step ID, including the old version of a removed step. Check that viewing either side sends zero requests and leaves the selected branch, draft and cumulative spending unchanged.

Use the [live interruption example](../verification/task-execution.md#live-plan-check) to build an offline fixture for the [Usage Dashboard](../adr/0013-usage-and-budgets.md). Run [evaluation and regression checks](../adr/0014-evaluation-and-regression.md) on the same fixture. Verify that missing evidence stays unknown and opening a baseline never starts a new model call.

## Later phases

### Phase 5 · Publish and schedule work

[ADR 0015](../adr/0015-artifact-publication.md) separates independent retention from permission to reuse an excerpt in a later occurrence.

1. **Publish a copy.** Let users inspect a version and its provenance before saving it independently in the same account. Explain retention after source deletion. Keep the original conversation-scoped artifacts subject to cascade deletion.
2. **Authorize references.** Bind a reviewed excerpt to an exact version, receiving Bot, model and purpose. Recheck before sending. Revocation prevents future reads and dispatches. It cannot recall text already sent.
3. **Create separate periods.** Give each schedule occurrence an independent task and budget. Require an explicit rule for previous reports. Preserve the [scheduler's](../../internal/scheduler/scheduler.go) due key, `schedule_retries` and scheduled permission scope. Add a dedicated admission contract before enabling scheduled work. Deduplicate a schedule retry, an in-period resume and the next occurrence separately.

Verify two consecutive reports with separate spending. The second can use only the approved first version. Test source deletion, revocation, account switching and missed occurrences.

### Phase 6 · Recover tools and handoffs

[ADR 0016](../adr/0016-agent-teams.md) describes team plans, review gates and handoff identity. These records alone cannot establish whether a remote operation completed.

Write a separate ADR for operation IDs, argument digests, destinations, grant generations, dispatch evidence, result provenance, expiry and retention. Reconstruct a bounded Pi context from Go. Never restore a process image, key or pending approval channel. Version any frame changes and rebuild the host and worker together.

| Operation                          | Recovery rule                                                                                                                                           | Required evidence                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Versioned local read               | Recheck permission and source version before reuse.                                                                                                     | Deletion or skill replacement prevents stale text from reaching a model.                   |
| Network read or paid call          | Distinguish verified results, explicit failure and uncertainty. Review renewed disclosure or cost.                                                      | No silent resend after stream loss. Expired evidence is visible.                           |
| Write, MCP, plugin or unknown tool | Query an external receipt or status where possible. Leave unverified results pending review.                                                            | Crashes around dispatch and local persistence cannot trigger a second automatic execution. |
| Bot handoff                        | Inspect the [linked child run](../../internal/agent/delegation.go) and revalidate the pairing and disclosure. Require fresh approval for a new handoff. | Never recreate a completed child. Revoked pairing or denial stops dispatch.                |

Qualify each operation class independently. Leave unsupported effects under manual review so the text-only release remains usable.

### Knowledge retrieval and other boundaries

After publication and revocation rules are defined, evaluate [read-only history and hybrid retrieval](../adr/0017-local-knowledge.md) over explicitly approved sources. Test that deletion, revocation and account changes remove access to indexed excerpts before exposing them to another Bot. Decide indexing policy separately from retention.

Review [daemon ownership](../adr/0018-daemon-first.md), [remote clients](../adr/0019-remote-clients.md) and [encrypted sync](../adr/0020-encrypted-sync.md) independently. None is a prerequisite for workspace task discovery.
