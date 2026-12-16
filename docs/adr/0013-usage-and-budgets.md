# 0013 — Separate reported usage, budget charges and estimated cost

**Proposed · 2026-12-16 · P1.** Extends [bounded execution](0009-parallel-runs.md) and [Run Explorer](0012-workspace-task-center.md#run-explorer-and-trace). The accounting rules below describe how to display the existing ledger. Workspace reporting and prices are proposed.

## Context

A user sees a larger task charge than the sum of the visible provider receipts. An interrupted request may already have cost money. The user needs to know what was measured, what still counts against the limit and which attempt caused the difference.

## Proposed decision

Build a read-only Usage Dashboard in the verified workspace. Start with today's totals and drill down by time range, Bot, provider, model, task and run. Record the time zone used to form day boundaries. Show counts, measured input and output, incomplete calls and available timings before introducing prices. A dashboard filter never changes a running budget.

| Value           | Source and rule                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Calls           | Count each local [model call ID](../../internal/storage/context.go) once, including unsuccessful dispatches. Keep kinds such as summaries visible. Repeated events, linked views and reused artifacts add no calls.                                           |
| Reported tokens | Sum valid, final, non-estimated provider counts. Keep estimates, missing directions and interrupted calls visible separately. Mark partial totals. A missing receipt cannot establish zero use.                                                               |
| Attempt charge  | Sum the attempt's [checkpoint charges](../../internal/agent/task_checkpoint.go). A limited task initially reserves estimated input plus bounded output. Valid final usage replaces that reservation. A lost outcome retains the reservation. Reuse adds zero. |
| Task budget     | Read [cumulative spending](../../internal/storage/sqlite/tasks.go) once across all attempts, including superseded steps. Never add this lifetime figure once per run. An unlimited task has no finite balance. Its call ledger still records measured usage.  |
| Estimated cost  | Require applicable model, provider, price version, units and currency. Label partial coverage, keep currencies separate and leave unknown prices unavailable. Never bill a reservation as measured consumption.                                               |

Use the call ledger for workspace totals and the checkpoint ledger for plan budgets. Correlate them by model call ID. Include each child call once even if its root and child are both visible. Explain calls without a task separately. A time filter scopes the usage slice, while any displayed lifetime limit remains explicitly lifetime-scoped. Follow [run measurement definitions](../observability.md#run-measurements) for elapsed time and approval waits. Parallel durations overlap.

### Worked interruption

The [live plan check](../verification/task-execution.md#live-plan-check) observed seven responses outside the host's commit boundary. Its test probe saw 1,120 input and 146 output tokens, including 200 for the lost merge. Only six receipts survived in the workspace.

| User-visible line                      | Tokens |
| -------------------------------------- | -----: |
| Confirmed from six committed calls     |  1,066 |
| Reserved for one interrupted call      |  1,187 |
| Counted against the 20,000-token limit |  2,253 |
| Remaining budget                       | 17,747 |

The test probe could account for 1,266 tokens. A reopened client cannot recover the missing 200 from SQLite. Show partial coverage and the reservation. Never infer an invoice or add the lost receipt to the retained reservation.

## Alternatives and consequences

Summing live usage events is cheap but sensitive to reconnects and incomplete delivery. Treating every budget charge as a receipt overstates known consumption. Query the existing records first, with bounded pages and scoped aggregates. Any later cache must be rebuildable and respect profile locking and source deletion. A local history total can fall after deletion.

## Verification and revisit

Reconcile the [live test](../../apps/cli/pi_tasks_test.go) and offline interruption fixtures without hard-coding a model's token counts. Cover duplicate events, mixed estimates, day boundaries, unlimited tasks, model changes, hidden children and profile switches. A refresh contacts no provider. Revisit before adding workspace spending limits, importing vendor invoices or retaining totals after source deletion.
