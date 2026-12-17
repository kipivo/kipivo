# Errors and recovery

**Error contract · D5.** Normalize failures at the Go boundary. Use stable codes for control flow, localized text for people and an opaque reference for diagnostics. The existing [account API](api.md) retains its HTTP and oRPC errors.

## Desktop feedback

Mount one [toaster](../packages/ui/src/toast.tsx) in the root document so feedback survives navigation. Use a stable toast ID for each operation. Keep recovery instructions beside the affected controls after the toast closes. Use localized messages without user input, credentials or raw service errors. See [E19](e2e/later.md#e19-account-access) for registration outcomes.

## Error contract

A client-visible failure contains `code`, a safe display key, a suggested action and an optional `runId` or `requestId`. It can include a validated retry delay. Limit details to an allowlist of structured values. Keep raw provider bodies, headers, database exceptions, credentials, file paths and prompt content out of the response.

| Code                     | Meaning                                                  | Safe next action                                             |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------ |
| `RUN_BUSY`               | Another run owns this conversation                       | Open it, wait or stop it                                     |
| `REQUEST_CONFLICT`       | A reused request ID has different input                  | Reload and confirm the intended operation                    |
| `STALE_SELECTION`        | Another window changed the selected path                 | Refresh the snapshot and choose a version                    |
| `UNSUPPORTED_CAPABILITY` | The model cannot handle a selected feature               | Change model or explicitly remove the feature                |
| `CONTEXT_CHANGED`        | A reference was removed or the Bot changed               | Check the sources and completed tool actions before retrying |
| `CONTEXT_OVERFLOW`       | Required content cannot fit                              | Shorten the input or change the model                        |
| `TOKEN_BUDGET_EXCEEDED`  | A scheduled request cannot fit the remaining user budget | Raise or clear the per-occurrence budget during review       |
| `OUTPUT_LIMIT`           | Generation reached the output limit                      | Narrow the request or adjust the maximum output              |
| `INVALID_CREDENTIALS`    | The credential is missing or rejected                    | Update the credential before retrying                        |
| `RATE_LIMITED`           | The provider rejected demand                             | Show a retry time when supplied                              |
| `PROVIDER_UNAVAILABLE`   | Connection or service failed                             | Preserve partial text and offer a user-directed retry        |
| `PROVIDER_TIMEOUT`       | The request exceeded its deadline                        | Explain any uncertain outcome before another attempt         |
| `EVIDENCE_UNAVAILABLE`   | A required lookup produced no usable evidence            | Withhold the unverified answer and offer search diagnostics  |
| `SEARCH_BLOCKED`         | The search destination resolved to a non-public address  | Keep the block and offer a different public source           |
| `SEARCH_UNAVAILABLE`     | The search service could not complete a required lookup  | Check the primary search service before retrying             |
| `TOOL_DENIED`            | A user or policy rejected an operation                   | Report denial to the engine without dispatch                 |
| `APPROVAL_EXPIRED`       | The decision deadline passed                             | Invalidate the proposal and reject late clicks               |
| `STALE_APPROVAL`         | A decision was consumed, revoked or superseded           | Refresh the pending action list                              |
| `RUN_CANCELLED`          | The user stopped execution                               | Keep partial content with stopped status                     |
| `RUN_INTERRUPTED`        | Recovery found unfinished work                           | Reconcile unknown effects and offer a linked run             |
| `STORAGE_UNAVAILABLE`    | A read, commit or migration failed                       | Stop new dispatch, preserve data and show recovery options   |

## Retry semantics

A model can exhaust its output allowance before producing visible text. A recorded cap of zero means the service set the limit. Try a shorter response or a different model. For an explicit cap, review the model settings and any shared task budget. Keep any reported usage and partial text. A length stop ends the turn without dispatching partial tool calls. For older failed turns, the desktop uses the original truncated chat call and its recorded output limit to explain the failure. It leaves stored error codes intact. The conversation shows one retry action for the latest unresolved attempt per question and keeps prior tool activity available.

A failure before accepting a send can leave the draft intact with no run. A lost acknowledgement is different. Resubmit exactly the same request ID and payload to discover whether the run already exists. Reconnection uses the last applied cursor. Neither operation should create a duplicate model call.

Once an external request may have been accepted, never assume replay is free or safe. A deliberate regeneration starts a new run with a new request ID. Show any uncertain tool result before a retry. Preserve the prior answer. Only offer automatic retries for explicitly idempotent operations within a bounded deadline.

A denied tool can yield a structured result and allow the run to continue. Cancellation and interruption are terminal outcomes. A late failure cannot turn an already completed run into a failed one. See the [state machine](runtime.md#state-transitions).
