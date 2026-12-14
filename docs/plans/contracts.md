# Phase 0.2 · Decisions before the first chat migration

[Roadmap](../../ROADMAP.md#phase-02--review-the-contracts) · [Design checks](../verification.md#phase-02--design-checks) · [First implementation](local-chat.md)

**Proposed design exercise.** Use one small conversation to check the boundaries between storage, the run manager, the provider and the view. Each section identifies a decision the next implementation needs. A walkthrough can expose an inconsistent design before it becomes a schema constraint. It cannot establish runtime behavior.

## D1 Select a branch

Use Q as the root question and A, B and C as three answers to Q. Select B, ask F, receive G, then edit F and send F2. Keep all earlier messages. The first part of the new answer G2 commits before the process exits.

| Operation                                            | Path visible after the operation                                        | Request path for that operation        |
| ---------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------- |
| Select B (`exact_endpoint`)                          | Q → B                                                                   | No request                             |
| Submit F                                             | Q → B → F                                                               | Q → B → F                              |
| Submit F2 after G completes                          | Q → B → F2                                                              | Q → B → F2                             |
| Switch sibling from F2 back to F (`restore_subtree`) | Q → B → F → G (restored via `lastSelectedChildId`)                      | No request                             |
| Restart after the G2 checkpoint                      | Q → B → F2 → G2, interrupted                                            | No request                             |
| Regenerate G2 explicitly                             | Keep the saved G2 available while the new answer starts                 | Q → B → F2                             |
| Regenerate fails before first chunk                  | Q → B → F2 → G2 plus the unattached failed run and Retry control        | Q → B → F2 (failed)                    |
| Save local edit on G2, then ask follow-up            | Display local edit with indicator; model context still uses original G2 | Q → B → F2 → G2 (original) → follow-up |

Confirm that the [store](../storage.md#transaction-boundaries) can represent both siblings under B, deterministic subtree restoration (`lastSelectedChildId`) vs explicit ancestor selection, zero-chunk failed regenerations, optional persisted local answer overlays, and an interrupted answer. Specify when the selection revision advances. A lost acknowledgement must resolve to the existing run before stale selection checks. See [C3 and C8](../verification.md#phase-1--local-conversation).

## D2 Resolve the exact model

Compare two hypothetical adapters. One accepts text only. The other can stream and propose tools. Switch from the second to the first while the draft requests a tool. The UI should identify the incompatibility. A stale UI submitting the old payload must also be rejected by Go before any external call. Keep the original draft.

Agree on the [capability fields](../providers.md#responsibilities) needed for the first model and the revision that a run captures. Unknown optional capabilities stay disabled. Capture the chosen model and its capabilities without storing a credential in the run.

## D3 Prove the budget

Apply the [worked token budgets](../context.md#worked-example) to the selected path. With an 8,000-token window, 2,000 reserved for output and a 500-token margin, input capacity is 5,500. The 2,000-token required content leaves 3,500 for history.

- Add a required tool exchange costing 1,000 tokens after extraction. The history budget falls to 2,500. The newest turn costs 1,200 and fits. The next costs 1,800 and cannot fit with it.
- Instead add a required exchange costing 3,501 tokens after permitted truncation. The required input alone reaches 5,501. Return `CONTEXT_OVERFLOW` with no further model request. Keep the call and result paired in history.

Agree on who counts serialized content and how the UI identifies omitted history. An omitted turn remains available when the conversation reopens.

## D4 Resolve authority at dispatch

Trace the same Bot and conversation through three invocations. An interactive search can use a saved interactive search grant. An interactive page read needs its own scope. A scheduled search with only that interactive grant becomes blocked.

Repeat the [grant identity check](../permissions.md#grant-identity) at call, run, conversation and Bot scope. Try a missing trigger, an expired decision and revocation between proposal and dispatch. Identify the trusted source of each ID and the point where policy is rechecked. Only the stable default Bot and run trigger need to exist in phase 1. Tool grants arrive in phase 2.

## D5 Decide what the user can retry

Compare a lost acknowledgement, a detached view and a process crash after an external action. The first reuses the same request ID, the second resumes from a cursor, and the third requires reconciliation before another effect. Stop after partial text must preserve that text even if the provider later reports completion.

Map each outcome to [recovery behavior](../errors.md), the visible controls and [measurements](../observability.md#run-measurements). Record only safe IDs, state, counts and durations. A stopped run without text has no first-text duration.

## Review outcome

For each D ID, record the agreed invariant, the guide or [decision record](../adr/README.md) that owns it, unresolved choices and the first executable check that can disprove it. Keep a decision open if the storage model and bridge require different outcomes for the same action. Physical SQLite details and provider choice belong to [phase 1](local-chat.md).
