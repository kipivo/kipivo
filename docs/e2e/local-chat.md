# Local conversation acceptance

[Standard and fixtures](../e2e.md#environments-and-fixtures) · [Controls](../interactions.md#proposed-chat-controls) · [Phase 1 plan](../plans/local-chat.md) · [C1–C11](../verification.md#phase-1--local-conversation)

**Local chat acceptance.** Exercise the native development window and repeat on the packaged app for release. Start each case with a separate test profile. Use the same profile through restarts within a case. The fixture records request IDs and invocation counts independently of the UI.

## E08 Local history

1. Sign in to an empty test profile, then stop the API. Create a conversation with the default Bot, send one question and complete one answer. Record the conversation, Bot and message IDs in the test harness.
2. Switch to a second conversation, leave a draft there and return. Check that the selection and scroll positions belong to the correct conversation. A failed create must leave the old selection intact.
3. Quit the process. Disable the fixture transport and reopen offline. Expect only the login screen. Restore access to the test account API and reauthenticate. The same Bot, question and answer appear once. The invocation count stays at one. The draft on the second thread survives.
4. Separately open a copy of a test profile that fails its upgrade. Require recovery guidance and a readable original store. An empty replacement silently losing the conversation fails this case.

Check exclusive writer recovery and invalid cross-conversation parents in C11. Use a disposable store for each destructive fault.

## E09 Model setup

Start with a new account. Choose the guided flow, save a test endpoint, load its catalog, select a model and open the composer. Expect no generation calls. Reload and verify the default. Switch to another account and verify the first account's model is absent. Separately try the offline demo without entering a key.

1. Configure a fixture endpoint with a rejected credential. Expect a masked error identifying the provider. Correct it and verify the configured model and capabilities. Count validation separately from generation.
2. Prepare a draft that fits the larger window. Switch to the smaller model and try a required input that exceeds its capacity. Preserve the draft and selection. Expect zero generation requests and an explanation of how to recover.
3. Shorten the input explicitly and send. Verify one request to the selected endpoint. Remove the credential, reopen the conversation and check that history remains readable. A new send needs setup.
4. Repeat with incompatible content when that capability is exposed. The content stays visible. The client cannot discard it or silently change models. Use C9 for capability paths that have no UI yet.

For disconnects and provider timeouts, use C7 and the [recovery rules](../errors.md#retry-semantics). Check that logs and displayed errors contain no credential or fixture prompt.

## E10 Send once

1. Focus the composer. Try blank text, commit a Chinese input method candidate with Enter, then insert a newline with Shift+Enter. The generation count remains zero.
2. Send with Enter and repeat rapidly while acceptance is pending. In a separate attempt double-click Send. Hold the acknowledgement after the store commits. The draft remains recoverable and no duplicate question appears.
3. Drop the acknowledgement. Retry the identical intent through the same client request ID. Verify the original run ID returns, the draft clears after acknowledgement and the accepted question appears once.
4. In a controlled bridge test, change the payload under the same ID. Require `REQUEST_CONFLICT`. Send a fresh intent while the first run is still active and require `RUN_BUSY`. The counts remain one user message, one run and one generation.

## E11 Stream and recover

Use the three-chunk fixture in independent runs. Record the last committed sequence and provider count before each interruption. Apply the [reconnect example](../runtime.md#worked-reconnect) to the real store and bridge.

| Variant         | Intervention                                                                                                   | Required observation                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation      | Pause after the first committed chunk. Scroll up, change threads and deliver another chunk.                    | No text leaks into the other thread. Return to the original scroll position. Jump to latest restores following.                       |
| Reload          | Reload the active thread while paused. Repeat one update and withhold another before sending a later sequence. | Recover the gap in order. Each fragment renders once. One provider request, unchanged usage and stable time to first text.            |
| Stop wins       | Stop twice before the last chunk commits. Deliver a late completion.                                           | The question and committed partial text remain. One cancelled state. Send becomes available again.                                    |
| Completion wins | Commit completion before the stop reaches Go.                                                                  | Keep the completed answer. A late stop cannot turn it into a cancellation.                                                            |
| Process loss    | End the test process after a checkpoint and reopen the same profile.                                           | One interrupted run and saved text. Zero additional requests until explicit retry. A retry with another model creates one linked run. |

Confirm missing usage stays absent. When the fixture cannot control a delivery boundary through the UI, attach the C4, C5 or C10 result separately.

## E12 Edit and send

Use the [message tree](../conversations.md#message-tree) and a fixture that answers once per accepted text request. Record IDs and path-match booleans without saving prompt text.

1. Send Q to produce A. Dismiss the model retry menu once and verify no request. Use **Retry with model** twice to produce B and C from Q. Choose B. Verify a test clipboard receives B, edit a local copy and cancel (confirming B is unchanged), then save a distinct local edit on B with zero provider calls and verify the "Edited locally" indicator survives reload. Cancel a question edit with a draft already present. The draft returns, B keeps its saved local edit and the provider count stays flat.
2. Send follow-up F and wait for G. The fixture sees Q → B (original generated text, not the local edit) → F. Record the current selection revision.
3. Edit F and explicitly send F2. Expect one additional run and one request with Q → B → F2. F and F2 share parent B and have distinct IDs. No A, C, F or G enters the edited request.
4. Reopen offline. Verify the new answer is selected and switching the sibling version from F2 back to F restores Q → B → F → G via subtree restoration with zero calls. Trigger a fixture-forced zero-chunk failure on **Retry with model** from G2 and reload; verify the prior selected answer stays intact alongside the failed regeneration's error and Retry action. Restore fixture access before checking stale edits so a network error cannot mask a stale revision.
5. In a separate attempt, submit a new edit using the revision from step 2 via a second view or a controlled bridge test. Expect `STALE_SELECTION`, no write and no generation. Keep the draft for correction.

Repeat Copy with a denied clipboard write. Expect a recoverable error, no success indication and no modification of the selected answer. Record [results by variant](../e2e.md#result-record).
