# 0024 — Persist workspace limits and bound queued model calls

**Proposed · 2026-12-16 · P1.** Extends [parallel execution](0009-parallel-runs.md). Persisting current limits is the first increment. Queue and rate policies need separate measurements. [ADR 0013](0013-usage-and-budgets.md) covers what users see on the usage dashboard.

## Context

A user lowers concurrency for a rate-limited endpoint. Reopening the workspace resets the [desktop control](../../apps/desktop/src/features/chat/parallel-limits-row.tsx) to the [Go pool](../../internal/agent/capacity.go) defaults of 8 global, 4 per provider and 4 per model. A plan, live chat and scheduled run may compete for the same endpoint. Limiting simultaneous calls alone cannot cap requests per minute or total spend.

## Proposed decision

The Go execution owner enforces one policy for the mounted account. The GUI and CLI read the same effective values. Pi can propose work within the policy. Each limit answers a different question.

| Control                     | Scope                                                                | When exhausted                                                           |
| --------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Concurrency                 | Workspace, provider and provider/model pair                          | Wait for all three slots together. No partial acquisition.               |
| Queue capacity and deadline | Pending work per workspace and root run                              | Reject excess work or expire the wait with a reason before dispatch.     |
| Request rate                | Configured provider or model window                                  | Delay eligible new calls until the window opens or the deadline expires. |
| Token budget                | Root and descendants, cumulative across attempts of one durable task | Bound output or refuse a call that cannot fit. Preserve unknown charges. |

### Persist the current policy first

Save the three limits as one versioned SQLite setting per workspace. Validate `1 ≤ model ≤ provider ≤ global ≤ 32` in Go. Use the current defaults for a missing setting. Reject stale edits and leave the active limits unchanged on a failed write. Serialize publication with dispatch so a successful update cannot be overtaken by an older one.

Load the policy before [starting schedules or accepting work](../../apps/desktop/workspace.go). If the record is corrupt, keep history available and offer a reviewed reset to defaults before dispatch. If a read fails, retry the read without overwriting the record. Lowering a limit lets existing streams finish and blocks new calls above the cap. Increasing it wakes eligible waiters. Rebuild the pool empty on restart.

### Bound waiting and dispatch

- Give independent roots a fair turn among eligible calls. Skip saturated providers so another endpoint can progress. Bound the queue and count waiting against a deadline. Show whether a call is waiting for capacity, throttled or refused.
- Hold no model slot during dependency resolution, approval, rate cooldown or queue waits. Remove cancelled waiters promptly. Take capacity immediately before dispatch and release it once when the stream ends. Recheck cancellation, source access and the current policy at the dispatch boundary.
- Honor a bounded provider cooldown after a rate limit. Share it across callers in scope. Preserve any unexpired cooldown needed across restart. A cooldown can delay a future call. It grants no permission to retry the failed request, change providers or repeat an uncertain effect.
- Preserve the [existing reservation boundary](../../internal/agent/model_calls.go). Refund a provisional reservation once if the call never reached committed dispatch. After dispatch, settle against reliable usage or retain the reservation under the [checkpoint rules](0010-durable-plan-tasks.md). Reused results incur zero fresh calls. Queue pressure cannot replenish a task budget.

## Alternatives and consequences

Per-window limits disappear on restart and multiply capacity across clients. A single FIFO queue lets a busy provider block unrelated work. An owner-managed policy adds scheduling and migration tests but needs no external quota service. Device-wide billing caps and shared quotas across accounts remain outside this proposal.

## Verification and revisit

Use a fake clock and blocking providers. Restart with saved limits, switch accounts, race edits, fail a settings write and reduce limits below active counts. Saturate one endpoint while another advances. Cancel and expire waiters, interrupt a dispatched call and resume a plan. Check peak concurrency, bounded waits, no slot leaks, one charge per dispatch and zero automatic retries. Revisit when queue age or observed provider throttling justifies per-provider overrides.
