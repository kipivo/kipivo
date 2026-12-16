# 0010 — Resume a plan from committed step results

**Adopted · 2026-12-16.** Extends [run ownership](0003-run-ownership.md), [message branches](0004-message-branches.md), [Pi and daemon ownership](0008-pi-and-daemon.md) and [bounded parallel execution](0009-parallel-runs.md). See the [design](../task-execution.md) and [delivery plan](../plans/task-execution.md).

[ADR 0011](0011-plan-replay.md) extends the same task with explicit replay after a plan edit. Resume still requires the pinned revision. [ADR 0012](0012-workspace-task-center.md) proposes workspace-wide discovery while keeping conversations responsible for retention.

## Context

A user runs two independent analyses and asks a third step to combine them. One analysis completes before a rate limit or process exit. The user wants to inspect that result, pay only for necessary new calls and decide whether to retry a request whose outcome is unknown.

Before this decision, [the run owner](../../internal/agent/work.go) retained the answers in memory until the combined message. A call manifest records an operation, a checked plan item records a user decision and a terminal run records the outcome of one attempt. None of these alone establishes that a result can be supplied to another step.

## Decision

Start with interactive, text-only plan execution. Bind one task to the original user input in one account workspace and conversation. Each attempt pins a saved plan revision and owns a distinct run. Continue only from the latest attempt after explicit review. Preserve earlier runs and create a sibling answer under the original input. Ordinary regeneration keeps its existing meaning.

Pi proposes the graph. Go validates dependencies, recipients and limits, owns dispatch and commits each completed step with its immutable artifact and event in the local SQLite database. Reuse references the original artifact. Keep the existing single active root per conversation. Count prior reservations with unknown usage against the task budget. Reopening the store reconciles interrupted work without sending requests.

An already dispatched operation without a committed outcome requires separate review before any new dispatch. Do not inherit one-time grants or infer permission from a hash. Deleting the conversation removes its tasks and outputs. The first release adds no cloud data, background service or new worker state.

## Alternatives and consequences

- A wave checkpoint loses a fast sibling when a slower sibling is interrupted. Per-step commits add bounded writes and keep the fast result available.
- Parsing the final Markdown loses provenance and cannot recover before that message exists. Storing step bodies locally increases disk usage and requires deletion and access checks.
- Reopening a terminal run makes event replay, cancellation and accounting ambiguous. A new linked run needs a task-level progress view and an explicit cumulative budget.
- Persisting a worker or tool transcript would couple recovery to protocol internals and could preserve expired permissions. Tool recovery needs separate evidence of external outcomes.

## Revisit when

Reconsider conversation ownership before a task can survive source deletion, span unrelated conversations or publish to other Bots. Review the dispatch protocol before enabling automatic retries, scheduled continuations or side effects. Revisit storage when measured artifact size or commit latency exceeds the release criteria.
