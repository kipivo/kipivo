# 0022 — Deliver committed updates to independent readers

**Adopted · 2026-12-16 · P0.** Extends [local history](0002-local-store.md) and [run ownership](0003-run-ownership.md). Supports [Task Center and Run Explorer](0012-workspace-task-center.md) with the current Go owner.

## Context

A chat view, a task list and a terminal may follow the same work at different speeds. Each needs to recover independently. An isolated probe on `22edb03` sent one notification to two waiting daemon clients. The shared channel woke one client and the other timed out. The old snapshot path loaded every text event for every selected run. Increasing the number of chunks increased the cost of opening the same answer.

## Decision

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
| Original query and filtering in Go                                  | 7.65–8.52 ms            |
| Filter event kinds in SQL                                           | 4.02–5.64 ms            |
| Same filter with a partial index on `(run_id, seq)` for those kinds | 1.61–1.65 ms            |

These local measurements exclude bridge transfer and rendering. SQLite v19 adds the partial index. The [repeatable checks](../verification/task-execution.md#p0-verification) measure first reads after reopen, warm reads, index size and write transactions. Reopening a connection leaves the filesystem cache warm.

### Reader bounds

The [desktop hint stream](../../apps/desktop/wake_stream.go) stores 128 identifiers and sequences per mount. Each long poll has an independent position and a five-second timeout. A new mount or overrun requests a refresh. Creation, branch selection, metadata changes and deletion wake [sidebar readers](../../apps/desktop/src/features/conversations/conversation-list.ts). They group hints received within 150 ms and skip text deltas. The [GUI subscriber](../../apps/desktop/workspace_events.go) reads the same stream locally or through the daemon and exits before a profile switch. In-process [run watchers](../../internal/agent/lifecycle.go) subscribe before reading the committed log and coalesce signals independently. Subscribers that see an accepted request before its worker registers wait for the handoff and drain the log again.

[ReadRunPage](../../apps/desktop/chat_bridge.go) returns at most 64 events within a 256 KiB encoded event budget, plus status, selection revision, high-water mark and reset flag. [The chat reader](../../apps/desktop/src/features/chat/useRunSubscription.ts) applies contiguous text deltas to the matching pending answer only. It takes a fresh snapshot on structural changes, gaps or oversized events and reconciles on focus, reconnect and a three-second timer. [Task readers](../../apps/desktop/src/features/chat/useTaskRead.ts) coalesce hints and reconcile visible data every five seconds. The trace reader pins its own upper bound and returns only allowlisted metadata.

## Alternatives and consequences

Polling every conversation multiplies reads. Broadcasting full transcripts increases disclosure and serialization costs. Independent hints and bounded queries add cursor handling while preserving [snapshot recovery](../runtime.md#delivery-and-recovery). No broker or second durable event log is needed.

## Verification and revisit

Follow one run from two clients. Stall one, drop and duplicate hints, commit during subscription, miss the final hint and reconnect after compaction. Both views must converge without duplicate text, charges or model calls. Verify account isolation, unchanged drafts, deletion and bounded memory. Compare both transports against the same fixture. Revisit if measured workspace refresh costs justify a durable workspace change cursor.
