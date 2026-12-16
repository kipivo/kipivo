# 0016 — Review team plans and record handoffs between Bots

**Proposed · 2026-12-16 · P2.** Builds on [Bot collaboration](../bot-collaboration.md), [bounded parallel execution](0009-parallel-runs.md) and [versioned references](0015-artifact-publication.md).

## Context

A research lead asks two Bots to collect evidence and analyze risks in parallel. A reviewer checks both outputs. The user approves a particular revision before a writer receives it. The user needs to know which Bot received which evidence, stop the remaining work and recover after a restart without duplicating a completed assignment.

## Proposed decision

A team template describes a draft DAG of roles, dependencies, priorities, expected results and review gates. Materializing it resolves actual Bots and destinations for review in one workspace. A template carries no credentials, grants, saved approvals or execution authority. Editing or importing a template sends nothing.

- **Plan.** Assign stable step IDs and pin the reviewed template revision. Validate cycles, recipients, pairings, depth, fan-out, trigger, model capabilities and budget in Go. Preserve the current limits in [delegation](../../internal/agent/delegation.go). An unsupported graph requires revision before dispatch. Keep scheduled delegation disabled.
- **Run.** Reuse Pi scheduling and Go admission, capacity and cancellation. Offer manual release, sequential execution or bounded parallel execution of ready steps. Priority breaks ties among eligible tasks. Waiting for a dependency or a review holds no model slot. Account for child calls once against the shared limit.
- **Handoff.** Record the source and receiving Bot, task, step, parent and child run IDs, destination, approved text or versioned references, decision and outcome. Preserve the exact transfer in its authorized conversation or artifact. The trace contains IDs and redacted status. Resolve published excerpts through [ADR 0015](0015-artifact-publication.md). The receiver uses its own context and grants.
- **Review.** Bind a decision to the intended recipients and the exact input and output versions. Changing a Bot, model, excerpt or producer invalidates the affected review. Rejecting a handoff blocks dependents that require it. Only explicitly optional dependencies can be skipped. A human review of a report grants no tool permission.
- **Control.** Pause future dispatches, report in-flight work separately and revalidate before continuing. Propagate cancellation to the intended live runs. Reassignment requires a fresh disclosure review. Retrying creates a linked attempt. Preserve completed siblings and show conflicting revisions to the user.

### Recovery boundary

A team history is evidence of progress. It cannot by itself prove an external operation succeeded. Associate each transfer with a durable operation identity, destination, input digest and child link. On restart, inspect the existing child before proposing another dispatch. Keep an ambiguous outcome under review. Never reconstruct an approval from an event or launch another child just because a parent receipt was lost.

The [text replay contract](0011-plan-replay.md) stays limited to text plans. Tool and handoff recovery still need the [operation-specific qualification](../plans/task-execution.md#phase-6--recover-tools-and-handoffs) for dispatch evidence, expiry, external outcomes and renewed consent. Keep unsupported effects manual.

## Alternatives and consequences

Sharing all transcripts would expose unrelated context. A second scheduler would split capacity, cancellation and budget ownership. Explicit transfers add review steps and provenance storage. They let the user inspect one edge without granting access to an entire team. The [Pi-Harness handoff record](https://github.com/wangmiaozero/pi-harness/blob/main/src/main/harness/orchestrator/handoff-service.ts) is a useful reference for tracking producers and consumers.

## Verification and revisit

Use a fork and join with two independently approved transfers. Deny one and verify no dependent dispatch. Change an artifact after review, revoke a pairing, cancel during handoff and restart after child completion but before parent settlement. Require one child per accepted transfer and zero inherited grants. Revisit before enabling code worktrees, scheduled teams or autonomous reassignment.
