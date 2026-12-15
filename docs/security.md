# Security boundaries

This guide defines required behavior for [local chat and accounts](../ARCHITECTURE.md#what-runs-today). The [December review](review-2026-12-14.md) covers an earlier snapshot. See the [0.1.0 archive](archive/0.1.0.md) for implemented boundaries, measured gaps and pending checks.

## Trust boundaries

| Boundary                      | Required behavior                                                                                                                                    | Failure check                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Development launcher          | Start the native session only after the [owned Vite server binds](desktop.md#development-launcher).                                                  | A responding foreign listener on 5173 survives and no native window opens.                              |
| Test process to PostgreSQL    | Validate the [test target](verification.md#database-selection) before fixture writes. Use credentials restricted to the disposable instance.         | A conflicting selector or unexpected database blocks setup without writes.                              |
| WebView to Go                 | Bind narrowly scoped commands. Derive the profile, Bot, trigger and current policy from trusted state. Validate IDs, ownership and inputs.           | Reject stale references, cross-conversation parents and unauthorized resources before dispatch.         |
| Model to tool                 | Treat model output, pages, files and retrieved memories as untrusted data. Validate completed proposals through the same Go policy for every engine. | Text in a page cannot grant file access, modify policy or activate a tool.                              |
| Interactive to scheduled work | Match the trigger on every grant. Check revocation immediately before dispatch.                                                                      | A scheduled call blocks even when the same Bot and conversation have interactive permission.            |
| Device to model               | Use the chosen endpoint and only the authorized context. Bind credentials to a provider. Review endpoint changes before releasing credentials.       | Changing models cannot silently route content or keys to another host.                                  |
| Device to cloud               | Require separate consent for sync and enforce account ownership.                                                                                     | Signing in alone cannot upload history. Account switching isolates pending writes.                      |
| Account API                   | Verify the session server-side, enforce origin and CSRF checks, propagate renewal cookies and honor revocation.                                      | An untrusted write leaves the session unchanged. Revoked credentials yield HTTP 401 on protected reads. |

## Files, network and credentials

[Native development](../README.md#isolated-native-development) defaults to a separate SQLite credential database for test accounts. The key shares the vault directory with the ciphertext, so copying that directory exposes both. Keep it out of logs, artifacts and backups. Packaged builds ignore the development configuration. A failed OS credential operation never enables SQLite credential storage.

- Resolve user-selected file references in Go. Revalidate access at use time, including changes in the resolved target. Scope access to the approved resource and operation. Keep arbitrary command execution and unrestricted path access out of the page.
- Keep the public web reader isolated from configured local model endpoints. Recheck redirects, resolved destinations and resource limits under the [web adapter rules](permissions.md#tool-adapter-requirements). Never attach browser cookies or model credentials to web research requests.
- Packaged builds store session cookies and provider keys in macOS Keychain or Linux Secret Service. The chat database holds credential references. If the store is unavailable, prompt for recovery and keep the workspace locked. See [legacy credential recovery](storage.md#location-and-ownership). On macOS, ad hoc local builds change CDHash on every rebuild and can break Keychain access across rebuilds. Use the fake credential store in automated tests and either a stable local signing identity or a single packaged build when verifying real Keychain persistence. Keep server secrets and PostgreSQL connection strings on the server.
- Treat local history, summaries, managed attachments and backups as private data. Document encryption, retention and deletion before release. Removing a managed attachment must leave the user's source file intact.

## Consent and recovery

Every approval identifies the action, destination, data category, duration and affected Bot. Show consequential actions separately. Reject attempts to broaden an already approved call. A revoked grant blocks subsequent dispatches. Stopping work cannot undo a completed external action.

On restart, expire pending proposals and run grants. Reconcile unknown external outcomes before offering a retry. Restore only the history and policy belonging to the active profile. Keep expired approvals out of actionable UI.

Use [redacted diagnostics](observability.md#privacy-and-diagnostics) and exercise [R1, R4–R6, C7, T1–T7, S2 and A1–A3](verification.md#planned-acceptance-tests) with isolated fixtures. Never use a personal database or real credentials for those tests.
