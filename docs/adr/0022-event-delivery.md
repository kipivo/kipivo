# 0022 — Deliver committed updates to independent readers

**Proposed · 2026-12-16 · P0.** Extends [local history](0002-local-store.md) and [run ownership](0003-run-ownership.md). Supports [Task Center and Run Explorer](0012-workspace-task-center.md) with the current Go owner.

## Context

A chat view, a task list and a terminal may follow the same work at different speeds. Each needs to recover independently. In the [daemon](../../apps/desktop/daemon.go), concurrent watches consume one shared channel. In a local probe on `22edb03`, one of two waiting RPC clients received a single wakeup. The other timed out with an empty response. The committed history remains available.

The [desktop subscription](../../apps/desktop/src/features/chat/useRunSubscription.ts) already serializes reads, checks sequences and reconciles periodically. After progress it requests a conversation snapshot. The [snapshot reader](../../internal/chat/impl.go) loads all events for each relevant run and then keeps just usage, tool and approval records. The [event query](../../internal/storage/sqlite/runs.go) has no page limit.

## Proposed decision

SQLite owns the durable state. Publish lightweight hints after commit. Give each subscriber a bounded queue or an equivalent independent wakeup mechanism. Slow readers may coalesce hints or reconnect. They cannot delay the writer or consume another client's notification. Detaching a reader leaves the run active.

| Reader              | Cursor and data                                                                                                                      | Recovery                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Active conversation | Apply contiguous events after the last applied `(runId, seq)`. Fetch changed message parts when needed.                              | Read a consistent snapshot and cursor when the selection changes, a gap persists or history has expired.      |
| Task Center         | Page scoped headers with a stable sort key and ID. Invalidate affected rows on workspace changes, including new tasks and deletions. | Refresh the visible page on entry, focus, reconnect or missed hints. A page cursor cannot order live changes. |
| Run Explorer        | Page one run's trace by sequence with an explicit upper bound. Load authorized bodies separately.                                    | Show missing ranges. Use committed checkpoints, calls and status for facts that remain available.             |

- **Subscribe before reading.** Register the listener, drain committed pages and repeat if a newer hint arrived during the read. Bound each page by count and encoded size. Advance only through data actually applied. Drop duplicates and never advance a cursor from a notification alone. If a single event exceeds the page budget, return an explicit recovery instruction so the reader cannot loop on an empty page.
- **Separate reads.** Keep the full ordered event reader for replay. Give snapshots a query limited to the kinds they display. A filtered result skips sequences by design and cannot serve as a contiguous stream. Obtain snapshot state and its high-water mark in the same read transaction.
- **Isolate readers.** Scope subscriptions to the verified workspace and its current mount. Drop stale responses on navigation, lock, restore or profile switch. Send identifiers and sequence hints only. Recheck access on each read. Keep a bounded reconciliation timer for silent disconnects and lost terminal notifications.

### Local read experiment

Two temporary Go test runs per variant on `22edb03` used a disposable SQLite database, 100 turns, 2,000 bytes per answer, 100 text events plus usage and completion per turn. Each run measured 40 warm `GetConversation` reads after three warmups and checked for 200 selected messages and 100 usage events.

| Snapshot query                                                      | p95 across the two runs |
| ------------------------------------------------------------------- | ----------------------- |
| Current query and filtering in Go                                   | 7.65–8.52 ms            |
| Filter event kinds in SQL                                           | 4.02–5.64 ms            |
| Same filter with a partial index on `(run_id, seq)` for those kinds | 1.61–1.65 ms            |

These are local read measurements from temporary variants. They exclude bridge transfer and rendering. Measure write latency, index size and cold reads before choosing the index. Keep a repeatable benchmark with any implementation.

## Alternatives and consequences

Polling every conversation multiplies reads. Broadcasting full transcripts increases disclosure and serialization costs. Independent hints and bounded queries add cursor handling while preserving [snapshot recovery](../runtime.md#delivery-and-recovery). No broker or second durable event log is needed.

## Verification and revisit

Follow one run from two clients. Stall one, drop and duplicate hints, commit during subscription, miss the final hint and reconnect after compaction. Both views must converge without duplicate text, charges or model calls. Verify account isolation, unchanged drafts, deletion and bounded memory. Compare both transports against the same fixture. Revisit if measured workspace refresh costs justify a durable workspace change cursor.
