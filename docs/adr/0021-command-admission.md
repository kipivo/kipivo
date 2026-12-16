# 0021 — Admit one run per user intent across local clients

**Proposed · 2026-12-16 · P0.** Extends [run ownership](0003-run-ownership.md) and [local RPC](0008-pi-and-daemon.md#background-mode). Applies to the embedded owner and the optional daemon. Changing the default owner is a [separate decision](0018-daemon-first.md).

## Context

A terminal loses the reply to a submitted job. The user needs to find out whether Kipivo accepted it before risking a second charge. Two deliberate submissions of identical text should still be able to start two jobs.

[Interactive admission](../../internal/agent/runner.go) already checks a stored client request ID, fingerprint and trigger. [Resume and replay](0011-plan-replay.md) also return the original receipt on retry. The [detached CLI](../../apps/cli/daemon.go) sends no request ID. Its [daemon handler](../../apps/desktop/daemon.go) creates the conversation and then generates an ID for each invocation.

In an isolated Unix socket probe on `22edb03`, submitting the same detached payload twice produced two conversations, two completed runs and two offline model calls. An unknown fixture model left an empty conversation after rejection. The current wire format cannot distinguish a retry from a second intent.

## Proposed decision

Use typed commands backed by the existing Go admission path. Start with detached runs. Keep the [single writer](0002-local-store.md), the [unique run request ID](../../internal/storage/sqlite/schema.go) and the existing receipt formats for chat and plan attempts.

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

Deduplicating prompt text suppresses legitimate repeats. A second command queue would introduce an extra recovery owner. Extending admission requires a compatible [protocol](../../internal/localrpc/socket.go) change. Reject unsupported retry semantics before mutation. Scope the deduplication guarantee to retained receipts. Any longer-lived deletion markers need a retention decision.

## Verification and revisit

Race two callers with one ID, discard the first reply, reconnect and repeat after restart. Expect one conversation, one run and one fixture call on the successful path. Inject a failure before commit and a crash before launch. Expect zero calls in both cases. Test a changed Bot, conflicting budget, stale selection, account switch, deletion and two intentional submissions. Revisit before accepting offline queues or commands from [paired devices](0019-remote-clients.md).
