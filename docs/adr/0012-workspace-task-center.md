# 0012 — Task Center, Run Explorer and Compare

**Proposed · 2026-12-16 · P0.** Builds on [workspace isolation](0007-account-workspaces.md), [durable tasks](0010-durable-plan-tasks.md) and [plan replay](0011-plan-replay.md). See the [delivery plan](../plans/task-execution.md#task-center) and [qualification cases](../plans/task-execution.md#replay-qualification).

## Context

A user returns to several conversations. One plan needs confirmation, another is still running and a third produced a revised report. The user needs to find each task, understand what happened and see which results changed before deciding whether to spend more.

Today [Chat.ListTasks](../../apps/desktop/task_bridge.go) requires a conversation ID. [Plan history](../../apps/desktop/src/features/chat/task-history.tsx) already navigates attempts and opens saved results. [Conversation refresh](../../apps/desktop/src/features/chat/useTaskDetail.ts) follows the selected conversation. The [automation inbox](../../apps/desktop/automations_bridge.go) lists scheduled results with different ownership and retry rules. None of these views is a workspace task index.

## Proposed decision

Build three views over committed records in the currently verified workspace. Keep one [Go execution owner](0003-run-ownership.md) and the [existing Pi worker](0008-pi-and-daemon.md). Go validates scope and controls dispatch, grants, spending and durable writes. Pi proposes work within that boundary. Viewing history starts no worker, model request or tool call.

| View         | Question                                 | Unit of navigation                                                            |
| ------------ | ---------------------------------------- | ----------------------------------------------------------------------------- |
| Task Center  | What needs my attention across Bots?     | One row per interactive task, with its source conversation and latest attempt |
| Run Explorer | What happened during this attempt?       | One run, its ordered events, calls, checkpoints and linked work               |
| Compare      | What changed since the previous attempt? | Two distinct attempts of the same task, matched by stable step ID             |

### Task Center

- **Read.** Page headers in Go with a bounded, stable cursor and deterministic tie breaking. Include source Bot and conversation, latest attempt, saved and total steps, outstanding risks, cumulative budget use and report availability. Filter by Bot, conversation, state and time. Load no transcripts or result bodies in the list.
- **Classify.** Derive active work, work needing review and finished reports from [stored facts](../../internal/storage/sqlite/tasks.go). A terminal run can have missing steps. Keep tasks without an assistant message discoverable. Distinguish an outstanding approval from a request with unknown outcome. Keep the scheduled inbox separate.
- **Refresh.** Treat committed event notifications as hints. Reconcile on entry, focus, sequence gaps and reconnect, including startup interruptions. Reject stale responses after a profile change and clear cached details on lock or sign-out. Opening a result leaves the current branch, draft and scroll position intact.
- **Act.** Navigate to the source explicitly. Stop only the displayed run ID. Open a fresh review of the latest attempt and selected revision before resume or plan replay. Preserve duplicate request handling and acknowledgement of uncertain calls. A stale list row grants no spending authority.
- **Retain.** Deleting the conversation removes its tasks and results. No view grants independent retention, disclosure to another Bot or permission to schedule work.

### Run Explorer and Trace

Start with interactive plan attempts. Show a linked history of `start`, `resume` and `replay`. Follow actual run and child links when available. Other chat runs, delegated work and scheduled occurrences may later share the reader while retaining their own identities and actions.

1. Load a bounded summary and the pinned dependency graph. Show independent steps side by side and distinguish skipped, interrupted, uncertain, failed, successful and reused work. Follow a reused result to its original producer.
2. Read [events](../../internal/storage/sqlite/runs.go) by run ID and sequence, [model calls](../../internal/storage/context.go) by local call ID and [checkpoints](../../internal/storage/tasks.go) by attempt and step. Correlate tool requests, decisions, outcomes, usage and terminal status by their recorded IDs. A tool timeline ID and a model call ID identify different records.
3. Show overlapping intervals when timestamps support them. Sequence orders events within a run. It cannot establish a total order across child runs. Mark gaps and unavailable timings explicitly. Reconcile from durable state when an event page is incomplete.
4. Keep the initial trace free of prompts, arguments, secret values, file contents and raw provider errors. Open authorized results separately through the [scoped reader](../../internal/agent/task_artifact.go). Follow the [diagnostic rules](../observability.md#privacy-and-diagnostics) for any future export.

Call read-only playback **View trace**. Reserve **Resume** for finishing the pinned plan and **Replay edited plan** for reviewed recomputation under [ADR 0011](0011-plan-replay.md). Viewing a past attempt never selects it as the next execution source.

### Compare

Default to the current and previous terminal attempts. Allow an explicit pair within one task after Go verifies both belong to the same workspace and conversation. Keep the selection independent of the active branch. A live run can show progress, but its partial totals cannot serve as a completed baseline.

- Align the two pinned plans by stable step ID. Surface insertions, removals, moves, edits, dependency changes, provider and model changes, actual reuse, new calls and failures. A matching output alone proves no reuse.
- Compare authorized instructions and result versions on demand. Use the saved inputs available to the caller. Mark missing evidence instead of reconstructing an old prompt from today's settings. A historical comparison cannot predict admission for a new replay.
- Show per-attempt calls, reported tokens, retained reservations, budget charges and available elapsed time separately. Keep the lifetime task budget visible once. Only show a cost estimate with a known price basis. See [ADR 0013](0013-usage-and-budgets.md).

For `A,B,C,D` with C depending on A and B, editing B should show A and D reused, B changed and C recomputed downstream. The new call vector is `[0,1,1,0]`. Removing B and its edge should leave B visible on the old side and show `[0,0,1,0]`. Earlier charges remain in the task budget. Comparing either pair submits zero calls.

## Delivery order

Priority sets review order. Each proposal needs a separate adoption decision. Keep the current text-plan contract until the proposed extension is adopted.

Start with retry behavior, event delivery and plan lineage. Persisting the current concurrency limits can proceed alongside read-only task discovery. Validate actions against the same admission rules in both owner modes. Add run comparison and usage reporting before expanding artifact retention, team execution or multi-device access.

| Priority | Decision                                                                                    | First evidence                                                                                                                             |
| -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| P0       | [Command admission](0021-command-admission.md)                                              | Retry a lost receipt with one run and one call. Reject an invalid model without creating an empty conversation.                            |
| P0       | [Event delivery and incremental reads](0022-event-delivery.md)                              | Let two clients converge after a missed wakeup. Measure snapshot reads and event writes on a long thread.                                  |
| P0       | [Plan lineage and explicit restore](0011-plan-replay.md#plan-lineage-and-explicit-restore)  | Reject direct replay of an ancestor. Restore it as a new revision with zero dispatches.                                                    |
| P0       | Task Center discovery, then actions                                                         | Find an interrupted task without a report. Recover missed events. Reject a stale cancellation. Duplicate confirmation creates one attempt. |
| P0       | Run Explorer and Trace                                                                      | Reconstruct a parallel wave after restart. Show an uncertain call once and follow a reused artifact to its producer.                       |
| P0       | Compare                                                                                     | Verify both call vectors above, unchanged branch and draft, zero dispatches and no access after account switch.                            |
| P1       | [Usage Dashboard and budgets](0013-usage-and-budgets.md)                                    | Explain the difference between measured tokens and reserved budget across attempts.                                                        |
| P1       | [Evaluation and regression](0014-evaluation-and-regression.md)                              | Compare repeatable cases locally without calling a model.                                                                                  |
| P1       | [Workspace limits and queued calls](0024-resource-governance.md)                            | Reload limits before the first scheduled call. Cancel a waiter without leaking capacity or spending tokens.                                |
| P1       | [Native provider adapters](0005-provider-contract.md#native-provider-adapters)              | Qualify a second protocol against common fixtures. Keep existing destinations and model settings intact.                                   |
| P1       | [Workspace backup and recovery](0023-workspace-recovery.md)                                 | Restore a database and its managed files together. Keep schedules paused and the previous generation recoverable.                          |
| P1       | [Published artifacts and recurring plans](0015-artifact-publication.md)                     | Verify deletion, revocation and separate budgets for two periods.                                                                          |
| P2       | [Agent Teams and handoff](0016-agent-teams.md)                                              | Review a transfer, interrupt it and verify that a completed child never runs twice.                                                        |
| P2       | [History and hybrid retrieval](0017-local-knowledge.md)                                     | Preview authorized sources offline. Remove revoked material from both retrieval paths.                                                     |
| P3       | [Daemon-first ownership](0018-daemon-first.md) and [remote clients](0019-remote-clients.md) | Prove one local owner across restarts before evaluating a separately paired client.                                                        |
| P3       | [Encrypted device sync](0020-encrypted-sync.md)                                             | Demonstrate conflict recovery between devices without copying local authority.                                                             |

## Alternatives and consequences

Walking every conversation in React multiplies bridge calls and exposes unnecessary content. A second task database or mutable task status duplicates ownership and complicates deletion. Bounded Go queries preserve one source of truth but require measured pagination and refresh costs. Start with the [list latency target](../plans/task-execution.md#rollout-and-rollback). Keep comparisons available when evaluation, remote access and sync are disabled.

[Pi-Harness](https://github.com/wangmiaozero/pi-harness/blob/main/README.zh-CN.md#harness) illustrates the value of grouping run inspection and comparison. Its [trace playback](https://github.com/wangmiaozero/pi-harness/blob/main/src/main/harness/replay/replay-service.ts) and [session checkpoints](https://github.com/wangmiaozero/pi-harness/blob/main/src/main/harness/checkpoint/checkpoint-service.ts) solve different problems from Kipivo's per-step commits. Use the interaction ideas as references and implement them independently over Kipivo's own records.

## Deferred scope

- Reconsider a file editor, Git client, project map and worktree isolation if coding becomes a primary workflow and a project permission model exists.
- Consider live voice separately after defining microphone consent, context selection and confirmation before dispatch. Desktop companions and a skin marketplace have no dependency on task recovery.
- Defer a Harness plugin SDK until event, evaluator and export contracts are stable. Future subscribers, evaluators, trace exporters and team templates need distinct permissions. Existing [tool plugins](../plugins.md), Skills and MCP registrations confer none of them.

## Revisit when

Review this design if measured queries miss the list target, if different tasks must be compared, or if another client needs control after the desktop owner exits. A new reader must preserve the same access checks, even when it only displays a summary.
