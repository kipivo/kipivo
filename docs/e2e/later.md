# Personal data, automation and account acceptance

[Standard and fixtures](../e2e.md#environments-and-fixtures) · [Controls](../interactions.md#later-features) · [Roadmap](../../ROADMAP.md#bot-context) · [Bot, schedule and account checks](../verification.md#phases-3-through-5)

**Workspaces, automation and accounts.** Record each feature only when its prerequisites exist. Use a native test profile during development and a packaged build for release. Decisions on retention, scheduling and sync are still open. Where a required policy has no defined outcome, mark the applicable variant Blocked.

## E17 Personal data

Use two isolated Bots, a synthetic source file and a distinct memory marker. First repeat [E15](research.md#e15-revoking-a-bot-grant) across both Bots.

1. Attach and remove the file before sending. Check the next fixture request excludes the contents. Add a managed copy explicitly and create a memory. Verify their owner and the search results.
2. Switch Bots. Check that the second Bot has no access to the first Bot's managed data or settings. Try the same operation through a fixture extension and require the same policy decision.
3. Cancel deletion once. Verify the record survives. Then confirm removal of the final references and reopen. Check search, derived summaries and the next model context. Deleted material must stay absent. The original source file remains intact.
4. Simulate a failed removal. The interface must surface the failure without claiming success. Test backup retention separately under the [data lifecycle policy](../storage.md#data-lifecycle).

## E18 Scheduled runs

Use a fake clock and a schedule with a documented time zone and missed-run policy. Keep the scheduler inside the desktop process.

- Give the Bot only an interactive grant. Advance to the due instant. Require a blocked occurrence with a reason, no interactive prompt and zero tool calls.
- Grant scheduled permission explicitly. Pause across a due time and resume. Verify that no run started while paused. Check the documented handling of missed occurrences.
- Cover sleep, wake, a daylight-saving transition, a clock change and restart at the same occurrence boundary. Count at most one run per due key. No work can continue after full process exit.
- Cancel a later active run, then open its notification. Match the occurrence ID and terminal state to history after restart. Dismissing a notification cannot start another run.

## E19 Account access

Use a packaged test profile and a separate HTTP test service. First prove local history opens offline. Enable connectivity only to the test service for account checks.

1. Cancel the email/password flow before submission. If a callback-based method is available, cancel its callback separately. Check that the active profile and account remain unchanged. Sign in successfully. Verify the device identity and zero sync uploads.
2. Exercise expiry and device revocation separately. A protected request using the former credential must fail. The UI offers reauthentication and local history remains readable.
3. Sign out, reopen offline and recheck the same conversation. A previous account's late response cannot restore its session. Keep all credential values out of evidence.

## E20 Sync isolation

Use two isolated packaged profiles and one HTTP test service. Specify the [conflict policy](../api.md#optional-sync-proposal), deletion rule and expected final state before the trial. Limit opt-in to one non-sensitive preference.

1. Edit offline on both devices. Delete the preference on one. Deliver the pending updates in reverse order, then duplicate one delivery.
2. Compare the confirmed revisions and final values on both devices with the agreed rule. Repeated delivery cannot resurrect deleted data. A conflict requiring user choice must show both versions.
3. Switch accounts with pending writes. Keep the second account opted out. Deliver a late response belonging to the first account. Verify zero writes and zero visible state changes in the second account.
4. Reopen both replicas. Confirm no history, files, credentials or permissions left either profile. Record [results](../e2e.md#result-record) per device and delivery order.
