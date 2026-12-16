# 0012 — Find and manage plan tasks across a workspace

**Proposed · 2026-12-16.** Builds on [account workspaces](0007-account-workspaces.md), [durable tasks](0010-durable-plan-tasks.md) and [plan replay](0011-plan-replay.md). See the [delivery plan](../plans/task-execution.md#task-center).

## Context

A user returns to several conversations after a long run. One plan needs confirmation, another is still running and a third produced a report. The user should be able to find all three without remembering which Bot ran them. Today [Chat.ListTasks](../../apps/desktop/task_bridge.go) requires a conversation ID. The [automation inbox](../../apps/desktop/automations_bridge.go) lists scheduled results with different ownership and retry rules.

The [schedule panel](../../apps/desktop/src/features/schedules/schedule-panel.tsx) and [inbox](../../apps/desktop/src/features/schedules/task-inbox.tsx) refresh on `schedule:changed`, completion, failure, cancellation and window focus. [Conversation history](../../apps/desktop/src/features/chat/useTaskDetail.ts) follows the selected conversation's cursor. Neither surface lists all interactive plans.

## Proposed decision

Add a Task Center for the currently verified workspace. Keep the conversation as the owner of every interactive plan, input and result. Start with a read-only list across conversations and Bots. Add actions through the existing run and task services after the list is reliable.

- **Read.** Go pages one row per task from the mounted SQLite store. Include the owning conversation and Bot, latest attempt, saved and total steps, outstanding risks, cumulative spend and report availability. Load bodies through the existing scoped artifact reader on demand.
- **Classify.** Derive progress from the latest attempt and its checkpoints. Show active work, work needing review and finished reports. A completed run with missing steps still needs attention. A task without an assistant message must remain discoverable.
- **Refresh.** Treat events as hints to reread committed state. Reconcile on entry, focus and reconnect. Discard pending responses and clear cached details on workspace changes. Include interrupted runs in reconciliation. Keep schedule rows and permissions separate.
- **Act.** Opening the list or inspecting a result must leave branch selection and drafts intact. Make navigation to a source explicit. Stop a specific run by ID. Route resume and replay through a fresh review of the latest attempt in the source conversation. Preserve the checks in [ADR 0011](0011-plan-replay.md). A stale row cannot authorize spending.
- **Retain.** Deleting the conversation removes its task rows and results. The Task Center grants no independent retention, search access, cross-Bot disclosure or scheduled execution rights.

## Delivery order

| Priority | Milestone                                              | Evidence needed to proceed                                                                                                                                             |
| -------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | Qualify replay and add workspace task discovery        | Verify branch changes and mixed attempts. Find an interrupted task without a report, isolate profiles and recover after a missed event.                                |
| P0       | Add Task Center actions                                | A stale cancellation cannot stop a newer run. Duplicate confirmation creates one attempt. Reopening a view sends no model requests.                                    |
| P1       | Publish independent artifacts and authorize references | Decide retention separately. Trace a saved copy to its source and prevent future use of a revoked reference.                                                           |
| P1       | Run recurring plans                                    | Give each occurrence its own task, budget and retry identity. Require explicit permission to use earlier reports.                                                      |
| Later    | Index approved material and assess tool recovery       | Define indexing, deletion and access rules before retrieval. Require a separate decision on operation evidence and external effects before retrying tools or handoffs. |

The later milestones are independent proposals. This record grants no new authority to the daemon, CLI or cloud service.

## Alternatives and consequences

Fetching every conversation and its history in React multiplies bridge calls and exposes unnecessary content. A separate task database or mutable task status would duplicate ownership and complicate deletion. A paged Go query keeps one source of truth but needs measured query costs and refresh behavior. Combining scheduled and interactive actions now could apply the wrong permission scope.

## Revisit when

Review this design if measurements show that an indexed query cannot meet the list latency target, if a task must survive its conversation, or if another client needs to control tasks after the desktop owner exits. Each change affects storage, access or execution ownership.
