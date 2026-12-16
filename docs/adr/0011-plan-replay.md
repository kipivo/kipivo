# 0011 — Replay affected steps after a plan edit

**Adopted · 2026-12-16.** Extends [ADR 0010](0010-durable-plan-tasks.md) and [message branches](0004-message-branches.md). Implemented in `561afff`. See the [execution contract](../task-execution.md#replay-across-revisions) and [verification record](../verification/task-execution.md#replay-verification). The [lineage and restore extension](#plan-lineage-and-explicit-restore) is also adopted.

## Context

A user revises the risk analysis in a completed proposal review. The recommendation depends on that analysis. The cost estimate and formatting check are still useful. Rerunning the whole plan would pay for those two steps twice. Changing the old report would obscure which inputs produced each recommendation.

## Decision

Keep a single conversation-owned task, its original question and its cumulative token limit. Each explicit action creates a distinct attempt and run after admission. A retry of an accepted request returns its original receipt.

| Action | Plan                                                           | Work                                                                     |
| ------ | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Start  | Saved interactive text plan                                    | Run unchecked steps in a new task.                                       |
| Resume | Same effective anchor and revision as the latest attempt       | Finish missing work or assemble a missing report locally.                |
| Replay | Strict descendant of the latest pinned plan with the same goal | Re-evaluate reuse against the edited plan, even after a complete report. |

The operation determines the stored kind. A resume after a replay keeps the revised plan and records `resume`. A changed goal or new question requires a new task. Regeneration remains a separate chat action.

[Go](../../internal/agent/task_replay.go) checks the latest terminal attempt, selected branch, Bot revision, provider destinations, model settings and ledger. Pi proposes the revised graph. Go validates it and visits jobs in dependency order. A stable step ID identifies a candidate in the latest attempt. Reuse requires a saved result, a matching effective input hash and a verified artifact and producer. A pending dependency prevents reuse downstream. A deleted step contributes no result. A later matching response cannot shrink the set of jobs already reviewed.

Preview sends no model requests. Before admission, the user reviews recipients, dependencies, maximum new calls and the balance. Confirm any stopped task and the cancelled steps or uncertain calls that could run again. Earlier charges remain on the task even when a step disappears. Go rechecks the preview in the write transaction. Replay and resume have distinct request fingerprints.

When an edit lives on a different message, admission saves a linked plan revision on the original question. Confirmed replay selects the original question in the admission transaction. This prevents a plan on the previous answer from hiding the new revision. This keeps the plan reachable after a crash before the first reply. The new sibling answer resolves the revised plan. Old attempts retain their pinned versions and artifacts. [SQLite v18](../storage.md#local-plan-results) allows several result versions for one step while preserving the producing attempt for each version.

## Alternatives and consequences

- Starting a fresh task for every edit loses reuse and separates spending for the same question.
- Using step positions or text alone can silently reuse a different dependency or disclose a result to a different model.
- Copying only the newest step bodies loses provenance. Keeping each version increases storage until the conversation is deleted.

The [lineage check](../../internal/agent/task_restore.go) walks the parent chain during review and again when admitting a replay. A missing link or a path exceeding 1,024 inspected revisions fails closed.

## Plan lineage and explicit restore

**Adopted extension · 2026-12-16 · P0.** An offline probe on `22edb03` changed B twice in a plan where C depended on A and B. After the second replay, selecting the first answer exposed an ancestor of the latest pinned revision. The previous gate accepted a replay preview estimating two new calls. The preview itself dispatched zero calls. Selecting an older answer should let a user inspect it without implicitly choosing a rollback.

| Action  | Eligibility                                                                  | Effect                                                                                                  |
| ------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Resume  | Exact plan key pinned by the latest eligible attempt                         | Finish missing work after a fresh review of the latest attempt.                                         |
| Replay  | A strict descendant of that pinned plan with the same goal                   | Preview reuse against the latest attempt and admit a new attempt only after confirmation.               |
| Restore | An explicitly selected historical revision from this task's verified history | Show the diff and save a new revision on the current plan line. Create no run, reservation or approval. |

Identify a plan by conversation, anchor and revision. Follow [stored parent links](../../internal/storage/sqlite/context.go) from the candidate back to the pinned key, including the copy saved on the original question during replay. Revision numbers are local to an anchor. Comparing numbers, text or goals cannot prove descent. Bound traversal and reject a missing parent, cycle, foreign conversation or unprovable path. Keep historical reads available.

For an ancestor or sibling, offer [Compare](0012-workspace-task-center.md#compare) first. Restore requires returning to the latest plan line, reviewing the target revision and confirming the copy. Recheck both revisions in the save transaction. Use the current head as the new revision's parent and record the historical source separately.

Preserve valid step identities under the [plan editor rules](../../internal/agent/task.go). Assign fresh IDs to reintroduced steps absent from the current plan. Keep the link to each source step so a fresh ID cannot hide an uncertain prior call. Carry all prior spending forward. Running the result requires a fresh replay review. A different goal still starts a separate task.

Recheck lineage and selection at preview and inside admission. Bind confirmation to the source attempt and target plan key. Use the [original receipt](0021-command-admission.md) on duplicate submission. Cover edits and moves, cross-anchor descendants, ancestors, siblings, an unrelated same-goal plan, stale confirmation and a crash after restore in [R06–R08](../plans/task-execution.md#replay-qualification). See the [P0 evidence](../verification/task-execution.md#p0-verification).

## Revisit when

Revisit this decision before accepting arbitrary historical versions, changing recipients, increasing a task budget or sending results outside the original conversation. [Task Center](0012-workspace-task-center.md) opens the same review as conversation history. Go rechecks admission in both paths.
