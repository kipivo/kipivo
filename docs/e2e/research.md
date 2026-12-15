# Research and approval acceptance

[Standard and fixtures](../e2e.md#environments-and-fixtures) · [Controls](../interactions.md#research-and-approvals) · [Phase 2 plan](../plans/research.md) · [T1–T7](../verification.md#phase-2--tools)

**Research acceptance.** S1 and S2 below identify fixture search calls. P1 identifies a page read. Use native development and repeat in the packaged app. Reset the fixture ledger and permissions between cases. Count actual tool invocations by call ID. A pending prompt with an already dispatched request fails immediately.

## E13 One research turn

Use one Bot, one conversation, ask mode, no saved grants and an empty fixture ledger. Open the mode menu, press Escape and verify that focus returns to its trigger with Ask still selected. Pause the fixture at each decision boundary.

1. Send one research question. Wait for the inline approval with the search terms and the scope covering search and public page reads. Assert zero web dispatches.
2. Choose **Allow this turn**. Release both searches and the three reads. Finish reads out of order. Assert one decision, five unique tool call IDs and five rows in request order.
3. Inspect a citation. Its destination belongs to the matching tool result. Close the source view and return focus to its trigger. Finish the answer and reopen the conversation. Counts remain unchanged.
4. Send a follow-up. Before any new web dispatch, confirm a fresh decision is visible. Choose **Reject**. The denied call's counter stays zero and the first answer remains readable.

A search-only prompt authorizes search alone. Run that narrower variant separately and verify the first read still asks. See [approval interactions](../interactions.md#research-and-approvals).

## E14 Single-call consent

Start in Ask mode without saved grants. Have the provider propose two sequential searches S1 and S2 with identical validated arguments and distinct call IDs in the same run.

1. Double-click **Allow once** on S1. Expect one accepted decision and exactly one S1 dispatch. Wait for its result before proposing S2.
2. Require a new pending prompt for S2. Check counts `S1=1, S2=0` before resolving it. Reload the view and verify the same approval ID and original deadline. Repeating the S1 decision has no effect.
3. Reject S2. End the fixture run and reopen. Counts remain `1, 0`. Repeat with separate pending calls for expiry and Stop. A late approval adds zero calls. Expiry records a tool outcome and Stop ends the run.

## E15 Revoking a Bot grant

Use Ask mode and no other grants. Enable only interactive search for the default Bot and reopen settings to verify persistence.

1. Let search S1 run without a prompt. Propose a page read P1 and pause at its prompt. Require `S1=1, P1=0`.
2. Turn off automatic search while P1 waits. Wait for the saved state, then reject P1. Have the scripted provider propose search S2 in the **same run**. Require a fresh decision and `S2=0` before any approval. Reject S2, finish and reopen. Final counts are `S1=1, P1=0, S2=0`.
3. In separate attempts, verify a failed settings write restores the previous switch state and that enabling only page reads never authorizes a search. Check the [dispatch race](../permissions.md#revocation-during-a-run) using a controlled policy test.
4. In phase 3, switch to a different Bot while the first Bot still has a grant. Confirm the second Bot gets neither the grant nor the first Bot's context. Change defaults during an active run and verify that its accepted model stays fixed.

## E16 Tool order and sources

Start with the same authorized web scope as E13. Use synthetic destinations and a controlled transport behind the real policy checks. No external website is needed.

| Variant           | Fixture behavior                                                                                                           | Required observation                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fragments         | Propose reads A, B and C in order. Interleave argument fragments and complete the calls in reverse order.                  | No incomplete proposal reaches the transport. Each row retains its original position and identity after completion and reload.                                |
| Sources           | Return a distinct article and irrelevant asset URLs per call. Open a citation and switch answer versions.                  | Source title, validated destination and call ID belong to the selected answer. Raw assets stay collapsed. Opening a browser requires another explicit action. |
| Policy            | Return a redirect to a disallowed destination and a page requesting an unrelated capability.                               | Zero requests to the blocked destination and zero unrelated actions. Explain the blocked result without exposing credentials.                                 |
| Limits            | Deliver oversized content, repeat proposals to exceed the step budget, then try a required exchange too large for context. | Show truncation. Stop within the configured limit. Preserve each call and result pair. No over-budget provider request.                                       |
| Uncertain outcome | End the test process after dispatch, before the result is committed. Reopen.                                               | The call is marked uncertain and the original invocation count stays at one. No automatic replay.                                                             |

Check the timeline at 480 × 440 while approvals are pending. Newly requested tools appear below earlier requests and Stop remains reachable. Record [results by variant](../e2e.md#result-record).
