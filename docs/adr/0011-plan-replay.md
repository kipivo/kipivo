# 0011 — Replay affected steps after a plan edit

**Adopted · 2026-12-16.** Extends [ADR 0010](0010-durable-plan-tasks.md) and [message branches](0004-message-branches.md). Implemented in `561afff`. See the [execution contract](../task-execution.md#replay-across-revisions) and [verification record](../verification/task-execution.md#replay-verification).

## Context

A user revises the risk analysis in a completed proposal review. The recommendation depends on that analysis. The cost estimate and formatting check are still useful. Rerunning the whole plan would pay for those two steps twice. Changing the old report would obscure which inputs produced each recommendation.

## Decision

Keep a single conversation-owned task, its original question and its cumulative token limit. Each explicit action creates a distinct attempt and run after admission. A retry of an accepted request returns its original receipt.

| Action | Plan                                                      | Work                                                                     |
| ------ | --------------------------------------------------------- | ------------------------------------------------------------------------ |
| Start  | Saved interactive text plan                               | Run unchecked steps in a new task.                                       |
| Resume | Same effective anchor and revision as the latest attempt  | Finish missing work or assemble a missing report locally.                |
| Replay | Different effective anchor or revision with the same goal | Re-evaluate reuse against the edited plan, even after a complete report. |

The operation determines the stored kind. A resume after a replay keeps the revised plan and records `resume`. A changed goal or new question requires a new task. Regeneration remains a separate chat action.

[Go](../../internal/agent/task_replay.go) checks the latest terminal attempt, selected branch, Bot revision, provider destinations, model settings and ledger. Pi proposes the revised graph. Go validates it and visits jobs in dependency order. A stable step ID identifies a candidate in the latest attempt. Reuse requires a saved result, a matching effective input hash and a verified artifact and producer. A pending dependency prevents reuse downstream. A deleted step contributes no result. A later matching response cannot shrink the set of jobs already reviewed.

Preview sends no model requests. Before admission, the user reviews recipients, dependencies, maximum new calls and the balance. Confirm any stopped task and the cancelled steps or uncertain calls that could run again. Earlier charges remain on the task even when a step disappears. Go rechecks the preview in the write transaction. Replay and resume have distinct request fingerprints.

When an edit lives on a different message, admission saves a linked plan revision on the original question. The new sibling answer resolves the revised plan. Old attempts retain their pinned versions and artifacts. [SQLite v18](../storage.md#local-plan-results) allows several result versions for one step while preserving the producing attempt for each version.

## Alternatives and consequences

- Starting a fresh task for every edit loses reuse and separates spending for the same question.
- Using step positions or text alone can silently reuse a different dependency or disclose a result to a different model.
- Copying only the newest step bodies loses provenance. Keeping each version increases storage until the conversation is deleted.

The current gate compares the effective plan key and goal on an eligible branch. It does not walk every parent link to prove descent. The [delivery plan](../plans/task-execution.md#replay-qualification) tracks that distinction and the branch cases still to verify.

## Revisit when

Revisit this decision before accepting arbitrary historical versions, changing recipients, increasing a task budget or sending results outside the original conversation. A future [Task Center](0012-workspace-task-center.md) can route users to this review without changing who authorizes dispatch.
