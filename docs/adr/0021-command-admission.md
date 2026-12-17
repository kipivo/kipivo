# 0021 — Admit one run per user intent across local clients

**Adopted · 2026-12-16 · P0.** Extends [run ownership](0003-run-ownership.md) and [local RPC](0008-pi-and-daemon.md#background-mode). Applies to the embedded owner and the optional daemon. Changing the default owner is a [separate decision](0018-daemon-first.md).

## Context

A terminal loses the reply to a submitted job. The user needs to find out whether Kipivo accepted it before risking a second charge. Two deliberate submissions of identical text should still be able to start two jobs.

[Interactive admission](../../internal/agent/admission.go) checks a stored client request ID, fingerprint and trigger. [Resume and replay](0011-plan-replay.md) also return the original receipt on retry. The previous CLI sent no request ID. Its daemon created the conversation before validating the model.

In an isolated Unix socket probe on `22edb03`, submitting the same detached payload twice produced two conversations, two completed runs and two offline model calls. An unknown fixture model left an empty conversation after rejection.

## Decision

The [CLI](../../apps/cli/daemon.go) and [daemon](../../apps/desktop/daemon.go) use [local RPC v5](0008-pi-and-daemon.md#background-mode) with the detached request contract introduced in v2. The [detached command](../../internal/agent/detached.go) maps a canonical client UUID to a scoped `cli_` key and a `detached/v1/` fingerprint. The transaction uses [the existing Go admission path](../../internal/agent/admission.go) and the [unique run request ID](../../internal/storage/sqlite/schema.go). The stored run is the receipt. The stored chat and plan receipts are unchanged. The desktop looks up a lost reply with `Chat.Query` and `run.receipt`, scoped to the conversation and request ID. An explicit conflict prevents this lookup. `Tasks.SubmitAttempt` still checks the selected mode, reviewed source and required acknowledgments.

1. **Identify the intent.** Generate an opaque request ID in the client before sending. Make it available to the CLI caller before waiting for a response and allow an explicit ID for a scripted retry. A new action gets a new ID. Bind pending commands to the verified workspace. Never retry them against a newly selected account.
2. **Authorize and match.** Go verifies the workspace and derives the trigger. Detached work retains scheduled permissions. Look up the ID before checking mutable selection or busy state. Compare the operation, trigger and a versioned fingerprint of the submitted inputs, including the Bot, destination, model, content, budget and applicable revision or preview. Exclude server-generated conversation and run IDs for a new conversation. Preserve matching for existing receipts.
3. **Commit once.** For new work validate the target and policy, then recheck the key and mutable preconditions in the admission transaction. Commit the new conversation if needed, input, selection, queued run and initial event together. Use the committed rows as the receipt. Only the winning admission may launch execution after commit.
4. **Reconcile.** Offer a scoped, read-only receipt lookup by request ID. For a detached retry after a lost reply, require an existing receipt and a matching fingerprint. A missing row cannot distinguish a failed submission from later deletion. A receipt proves acceptance only. If the owner dies after commit, [startup recovery](../runtime.md#delivery-and-recovery) still applies.

| Request or failure                                                              | Required outcome                                                                                                                                    |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same ID and same intent, including racing submissions                           | Return the original conversation and run. Do not dispatch again.                                                                                    |
| Same ID with a different command, input or trigger                              | Reject the conflict without disclosing another caller's result.                                                                                     |
| New ID with the same text                                                       | Apply normal admission. A user can intentionally repeat work.                                                                                       |
| Validation failure or rollback                                                  | Leave no new conversation, message, run or event.                                                                                                   |
| Lost reply, deleted history or [restored workspace](0023-workspace-recovery.md) | Look up the receipt first. If it is unavailable, report an unknown outcome and require a fresh decision. Never recreate deleted work during lookup. |

Keep cancellation bound to the displayed run, approval to its pending operation and scheduling to the occurrence key. A new command ID cannot override those constraints. A retry after an uncertain external effect still requires the applicable review.

## Alternatives and consequences

Deduplicating prompt text suppresses legitimate repeats. A second command queue would introduce an extra recovery owner. The [socket server](../../internal/localrpc/socket.go) rejects incompatible versions before mutation. A rejected handshake stops startup instead of opening another local owner. Stop an older daemon before upgrading the desktop and CLI together. Scope the deduplication guarantee to retained receipts. Any longer-lived deletion markers need a retention decision.

## Verification and revisit

The [admission benchmark](../../internal/agent/admission_test.go) writes through the first event and rolls back to keep each iteration identical. It excludes model execution and rendering. Use the same fixture on each revision.

```sh
go test -p 1 -run '^$' -bench '^BenchmarkTurnAdmission$' -benchmem -benchtime=800ms -count=3 ./internal/agent
```

With 100 turns and 2,000 bytes per answer on an Apple M5 Pro, the median of three runs on `d9150ca` was 543 µs and 512,150 allocated bytes per operation. Reading only the selection, targeted messages and indexed next position gave 164 µs and 32,259 bytes. With one turn the same path took 165 µs and 32,282 bytes. These figures describe a local SQLite fixture.

[Socket tests](../../apps/desktop/detached_test.go) and [failure injection](../../internal/agent/detached_test.go) cover the [P0 acceptance cases](../verification/task-execution.md#p0-verification). Race two callers with one ID, discard the first reply, reconnect and repeat after restart. Expect one conversation, one run and one fixture call on the successful path. Inject a failure before commit and a crash before launch. Expect zero calls in both cases. Test a changed Bot, conflicting budget, stale selection, account switch, deletion and two intentional submissions. Revisit before accepting offline queues or commands from [paired devices](0019-remote-clients.md).
