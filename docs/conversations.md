# Conversations and answer versions

**Branch contract · D1.** [ADR 0004](adr/0004-message-branches.md) explains the choice. The [local store](storage.md) owns the tree. React displays a selected path and lets the reader inspect other versions.

## Message tree

Each message has a stable ID, a conversation ID, an optional `parentMessageId`, a role, a position, an optional `lastSelectedChildId` hint, and—for assistant answers—an optional persisted `localEdit` overlay (keeping original generated parts immutable). The first user message has no parent. Editing a root can create another root in the same conversation. Each conversation holds an optional `activeLeafMessageId` and a selection revision. An empty conversation has no selected leaf.

```mermaid
flowchart TD
  Q["Q · Compare these designs"] --> A["A · First answer"]
  Q --> B["B · Regenerated answer"]
  Q --> C["C · Another model"]
  B --> F["F · Explain the trade-off"]
  F --> G["G · Follow-up answer"]
```

When the user selects B and asks F, the provider receives Q, B and F in that order. A and C remain available for inspection. Regenerating B from Q uses the path ending at Q, excluding B, F and G. A new answer becomes a sibling of B. Reopening the conversation restores the selected path without starting a run.

## Commands and invariants

The [chat service](../internal/chat/impl.go) looks up a visible conversation in the same transaction as its messages and draft. Branch selection and local edits return a snapshot of the committed change. Projection failure rolls back the change. A subtree hint must point to a direct child. The worker uses the occurrence link to write a private scheduled answer, which stays out of chat reads and edits. Only the scheduler can stop that execution after verifying the occurrence and run IDs together.

Each successful [navigation](../apps/desktop/src/features/chat/conversation-selection.ts) owns a new view, even when reopening the same conversation. An earlier reply may reconcile its [request receipt](../apps/desktop/src/features/chat/run-submission.ts) and [draft](../apps/desktop/src/features/chat/conversation-state.ts) without replacing the current view. Each conversation serializes draft saves with admission so retyping identical text survives an older acknowledgement. Users can leave while a send is pending. Reopening waits only for the target conversation's queued writes before reading its snapshot.

| Intent                 | Store operation                                                                                                                             | Provider context                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Send                   | Attach a new user message to the selected leaf. Capture its ID in the run.                                                                  | Ancestors through the new input                                                    |
| Regenerate             | Resolve the selected answer to its original input. Link the new run to the previous run. Create a sibling answer on first committed part.   | Ancestors through the original input                                               |
| Edit and send          | Create a sibling user message with the original parent and new content. Keep the original descendants.                                      | Ancestors through the new version                                                  |
| Edit answer locally    | Persist or clear an optional `localEdit` overlay on the selected assistant message. Keep generated parts immutable.                         | No model request; subsequent turns continue using the original generated parts     |
| Switch version         | Follow `lastSelectedChildId` (or the latest descendant) from the chosen sibling to restore its subtree leaf, updating hints along the path. | No model request                                                                   |
| Select explicit fork   | Persist an explicit ancestor message as `activeLeafMessageId` when forking directly from an earlier node.                                   | No model request                                                                   |
| Recover partial output | Preserve the answer with a visible interrupted, failed or cancelled status.                                                                 | Exclude partial output by default. Require an explicit choice to continue from it. |

Here a **leaf** means the endpoint of the selected path (`activeLeafMessageId`). Distinguish switching sibling versions at an ancestor branch point (which walks down `lastSelectedChildId`—falling back to the latest created descendant—so switching from `F2` back to `F` restores `Q → B → F → G`) from explicitly selecting an ancestor endpoint to fork a new child directly under it. Readers can inspect other branches without mutating that endpoint. Editing a local draft does not send it. The send action always carries an explicit intent.

- Validate all references in Go. Parents belong to the same conversation, precede the child and never change. Reject cycles, dangling parents, cross-Bot references and invalid regeneration targets.
- Keep the input, answer, tool records and citations linked to the producing run. Model tool requests and results stay paired inside that run. An answer version never inherits another run's tool grants.
- **Zero-chunk terminal runs.** `Regenerate` leaves `activeLeafMessageId` on the prior answer until the first committed answer part arrives. If a regeneration (or send) ends in `Failed`, `Cancelled` or `Interrupted` before producing any answer part, no empty assistant message is fabricated; `GetConversation` surfaces the unattached terminal run (linked via `inputMessageId` and `previousRunId`) alongside that turn with its safe error code and an explicit Retry action so reload or restart never loses the failure.
- **Local answer edits.** Saving a local edit stores an overlay on the assistant message and shows a clear "Edited locally" indicator with a Revert action. Original generated parts stay intact and remain the authoritative model context for follow-ups.
- Check the expected selection revision inside the write transaction after request deduplication. A stale view reloads the latest selection before submitting a new intent. A retry of a previously accepted request still returns its run ID.
- For the first release, allow one active run per conversation. Other views can browse history while it runs. Serialize selection changes and new sends after termination. Append partial text to one answer record. The first saved answer part updates the selected leaf and ancestor `lastSelectedChildId` hints atomically.
- Keep all versions until explicit deletion. Remove dependent summaries and unreferenced managed attachments under the [data lifecycle rules](storage.md#data-lifecycle). Never silently reparent descendants.

See [context construction](context.md) for what actually goes to a model and [C8–C11](verification.md#planned-acceptance-tests) for coverage.
