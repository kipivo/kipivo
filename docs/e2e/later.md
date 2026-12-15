# Personal data, automation and account acceptance

[Standard and fixtures](../e2e.md#environments-and-fixtures) · [Controls](../interactions.md#later-features) · [Roadmap](../../ROADMAP.md#bot-context) · [Bot, schedule and account checks](../verification.md#phases-3-through-5)

**Workspaces, automation and accounts.** Record each feature only when its prerequisites exist. Use a native test profile during development and a packaged build for release. Decisions on retention, scheduling and sync are still open. Where a required policy has no defined outcome, mark the applicable variant Blocked.

## E17 Personal data

Use two isolated Bots, a synthetic source file and a distinct memory marker. First repeat [E15](research.md#e15-revoking-a-bot-grant) across both Bots.

1. Attach and remove the file before sending. Check the next fixture request excludes the contents. Add a managed copy explicitly and create a memory. Verify their owner and the search results.
2. Switch Bots. Check that the second Bot has no access to the first Bot's managed data or settings. Try the same operation through a fixture extension and require the same policy decision.
3. Cancel deletion once. Verify the record survives. Then confirm removal of the final references and reopen. Check search, derived summaries and the next model context. Deleted material must stay absent. The original source file remains intact.
4. Repeat cancellation and confirmation for both an attachment and a conversation with multiple branches. A cancelled action issues zero delete calls. A failed transaction leaves the record and copy intact. Test a shared copy before and after its last reference is removed.
5. Deny file removal after a successful database commit. Observe an absent record, a pending warning, a durable queue entry and an intact managed copy. Restart offline with removal still blocked. Restore access and retry twice. Verify the queue drains and the original source survives. Repeat with an unrelated pending item and a failed status read using the [cleanup matrix](../plans/0.1.7.md#managed-files).

Record injected failures separately from packaged behavior. Test backup retention separately under the [data lifecycle policy](../storage.md#data-lifecycle).

## E18 Scheduled runs

Use a fake clock and a schedule with a documented time zone and missed-run policy. Keep the scheduler inside the desktop process.

- Give the Bot only an interactive grant. Advance to the due instant. Require a blocked occurrence with a reason, no interactive prompt and zero tool calls.
- Grant scheduled permission explicitly. Pause across a due time and resume. Verify that no run started while paused. Check the documented handling of missed occurrences.
- Cover sleep, wake, a daylight-saving transition, a clock change and restart at the same occurrence boundary. Count at most one run per due key. No work can continue after full process exit.
- Cancel a later active run, then open its notification. Match the occurrence ID and terminal state to history after restart. Dismissing a notification cannot start another run.

## E19 Account access

Use a packaged test profile and a separate HTTP test service. First prove the login shell opens offline without loading any workspace data. Enable connectivity only to the test service for account checks.

1. Cancel the email/password flow before submission. If a callback-based method is available, cancel its callback separately. Check that the active profile and account remain unchanged. Sign in successfully. Verify the device identity and zero sync uploads.
2. Exercise expiry and device revocation separately. A protected request using the former credential must fail. The UI returns to login. Access to saved history resumes after authentication.
3. Sign out and reopen offline. Neither the home URL nor Back can expose the conversation. Sign in again to verify the saved copy. A previous account's late response cannot restore its session. Keep all credential values out of evidence.
4. Repeat sign-out with the service offline and with HTTP 503. When credential removal succeeds, verify local sign-out and an unconfirmed server result. Verify that no later request reuses the old session.
5. Independently deny credential removal with and without confirmed server revocation. Check the [sign-out matrix](../plans/0.1.7.md#sign-out) in a fresh client. Pending cleanup must prevent automatic session restoration and preference replay. Restore access, retry locally, sign in as another user and deliver a late result. That user's session and settings survive.

6. Repeat with Resend and SMTP separately. Require verification before the first login. Use an isolated inbox to verify the code once, reject reuse and reset the password. Verify that the previous session no longer opens a workspace. Repeat without a mail provider and check that registration still creates a session.
7. In the same OS profile, switch from A to B and then back. Only A can see its conversations, drafts, managed files, providers, grants and scheduled runs. Verify the old scheduler stops and an A notification cannot open a B record.
8. Reject the local credential write after a successful registration. The toast confirms account creation. The form returns to sign-in with the email retained, the password cleared and persistent recovery guidance. Dismissing the toast must leave the guidance visible and the workspace locked. Test an explicit duplicate registration separately. Neither toast may include account details.

9. Enable [Google and GitHub](../api.md#google-and-github-sign-in) one at a time, together and with neither configured. Check the visible buttons. Sign in on the web and desktop. Cancel the browser, deny consent, expire a ticket and replay a successful callback. No failure may unlock a workspace. Check a subsequent successful attempt.
10. Try an existing email before linking. Verify the original identity and explicitly bind a provider with a verified matching address. Sign out and sign in through the new method. Confirm the same workspace opens. Reject a mismatched email, a revoked initiating session and removal of the last usable method. Try concurrent removals.
11. Deny a read from the default macOS Keychain. Expect unlock guidance and a locked workspace. A missing item on first launch should show the sign-in form without a warning.
12. After a successful unlink, fail the next login-methods read. Check that the confirmation remains accurate and stale controls disappear. Retry the read and verify a single unlink request. Distinguish an already removed method from the last usable method.

Use an injected credential store for deterministic failures. Record the packaged OS credential check separately.

## E20 Sync isolation

Use two isolated packaged profiles and one HTTP test service. Specify the [conflict policy](../api.md#optional-theme-sync), deletion rule and expected final state before the trial. Limit opt-in to one non-sensitive preference.

1. Edit offline on both devices. Delete the preference on one. Deliver the pending updates in reverse order, then duplicate one delivery.
2. Compare the confirmed revisions and final values on both devices with the agreed rule. Repeated delivery cannot resurrect deleted data. A conflict requiring user choice must show both versions.
3. Switch accounts with pending writes. Keep the second account opted out. Deliver a late response belonging to the first account. Verify zero writes and zero visible state changes in the second account.
4. Reopen both replicas. Confirm no history, files, credentials or permissions left either profile. Record [results](../e2e.md#result-record) per device and delivery order.
