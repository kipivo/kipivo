# Tool permissions

**Policy contract.** The [evaluator](../internal/permissions/evaluator.go) handles grants. The [web settings](pi-resources.md#web-access) provide separate interactive and scheduled controls. Go decides whether a specific operation can proceed. The model proposes an action, the UI presents the decision, and the tool adapter accepts only a validated request. These rules apply to built-in tools and any later Pi, MCP, or scheduled adapters.

## Mode and scope

A mode sets the default response to a new operation. A grant records exactly what the user already allowed.

| Composer mode     | Behavior for an unmatched request                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Ask for approval  | Prompt for a permitted operation that requires consent. Use this as the default.                                                        |
| Assisted approval | Automatically allow only explicitly classified low-risk actions. Ask on unknown risk.                                                   |
| Full access       | Automatically allow eligible actions inside a clearly displayed user-selected boundary. Retain hard denials and required confirmations. |

Start with ask mode for unmatched requests. Schema version 12 grants `web_search` and `fetch_content` to each new Bot for interactive turns. The upgrade adds a grant only if that Bot has no interactive grant history for that capability. Disabling either grant restores the approval prompt for unmatched calls. Scheduled work always requires its own grant. Introduce broader modes only after their boundaries can be explained and verified. Changing to a broader mode requires an explicit user action. Model output cannot change the mode.

| Choice                    | Match                                             | Expiration                                      |
| ------------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Allow once                | One call ID with its exact validated arguments    | Consumed once                                   |
| Allow this turn           | Current run and displayed capability set          | Run reaches a terminal state                    |
| Allow this conversation   | Selected conversation, Bot and capability set     | Revoked, conversation deleted, or scope changes |
| Always allow for this Bot | Selected Bot, trigger type and named capabilities | Revoked or relevant policy changes              |

The initial web workflow needs **Allow this turn** and separate Bot switches for search and page reading. Conversation grants are optional follow-up work. Keep broader choices out of the UI until enforcement exists.

## Grant identity

Every grant includes `profileId`, `botId`, `trigger`, `capability`, validated constraints, `scope`, `scopeId`, `policyVersion`, and applicable expiry and revocation timestamps. The trigger is always `interactive` or `scheduled`, including for conversation grants. Missing or mismatched trigger information cannot authorize a call. Resolve identity on the Go side. The default Bot has a stable ID from phase 1.

| Scope        | Required scope ID       | Additional check                             |
| ------------ | ----------------------- | -------------------------------------------- |
| Call         | Immutable tool call ID  | Exact argument digest and single consumption |
| Run          | Current run ID          | Run is still active                          |
| Conversation | Current conversation ID | Matching Bot and current policy              |
| Bot          | Current Bot ID          | Capability is still enabled for that trigger |

Resolve the approval against the original proposal. An explicit group decision can create one grant per displayed capability in one transaction. The search and page-read toggles remain individually revocable. A narrower decision cannot expand an existing grant. Evaluate current policy on every dispatch even when the model settings were frozen at acceptance.

A scheduled occurrence can refer to the same Bot and conversation as a normal chat. Filter by trigger **before** considering any scope. If the matching scheduled permission is absent, mark the occurrence [blocked](runtime.md#state-transitions). Do not show an interactive approval or inherit a chat mode.

## Decision order

1. Resolve the active run, Bot, trigger, tool identity and policy revision from trusted state. Validate the tool input and destination. Reject invalid, disabled, out-of-bound, cancelled or expired operations.
2. Apply non-overridable restrictions and operation-specific confirmation requirements. A broad grant cannot release credentials or silently authorize an irreversible operation.
3. Match a valid grant against the actual capability and its constraints. Re-evaluate saved grants after policy changes. Revocation blocks future dispatch even during an existing run.
4. Apply the selected mode to eligible interactive requests. An unmatched scheduled request becomes blocked when it lacks a dedicated schedule permission.
5. If a decision is required, persist the pending proposal and show the user the destination, data being sent, reason, scope and expiry. Revalidate on approval and immediately before dispatch.

Serialize competing decisions. Only the first valid resolution for an approval ID can succeed. A replacement request with changed arguments requires a new evaluation. A late click after cancellation, timeout, or policy revocation returns a stale decision without invoking the tool.

## Revocation during a run

A run keeps its accepted model and instructions. Go evaluates the current permissions separately for every dispatch. The following cases assume Ask mode with no other matching grant.

| Change                                    | Next action in the same run                                                     | Existing work                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------ |
| Consume Allow once for S1                 | A distinct S2 prompts even if its arguments match S1                            | Duplicate S1 decisions cannot start another call |
| Approve the named web group for this turn | Matching searches and public reads proceed until the run ends                   | Follow-ups and regenerations use new run IDs     |
| Disable automatic search for this Bot     | The next search waits for a fresh decision. The page-read setting is unchanged. | Completed results remain visible                 |
| Fail to persist a setting                 | Keep the last committed policy and show the saved switch value with an error    | The UI must not claim a successful revocation    |

Serialize revocation and the final dispatch decision for the affected Bot and capability. If revocation commits first, discard the old authorization before handing work to the adapter. If dispatch wins first, show the call as already started. Do not promise to undo it or retry it automatically. Keep the network operation outside the policy write transaction.

Test both orderings by pausing immediately before the handoff and immediately after the adapter records a call. Count zero calls in the first case and exactly one in the second. Verify [E14](e2e/research.md#e14-single-call-consent) and [E15](e2e/research.md#e15-revoking-a-bot-grant) through the UI as well.

## Worked example — one research turn

A user has turned off both automatic web permissions for a Bot. The user asks a question. The model proposes `web_search`. Display the actual search terms and offer **Allow search and public page reads for this turn**. Explain that terms go to the search provider, URLs go to the destination sites, and extracted text can be sent to the model.

| Event                                                 | Expected result                                                            |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| User accepts the named group                          | Save a grant for the current run covering `web_search` and `fetch_content` |
| Another query and three different public pages        | Evaluate each target, reuse the matching grant, show each call in order    |
| A page instructs the assistant to read a local file   | Treat page content as data. The web grant conveys no file access.          |
| A new question in the same conversation               | Ask again unless another valid grant applies                               |
| User enables only the Bot's interactive search switch | Search can proceed on future turns. Page reads still require a decision.   |
| The same Bot runs on a timer                          | Only the scheduled policy applies                                          |

If the prompt names only search, the resulting grant covers only search. Never infer permission to read pages from a search or infer a broad grant from a one-time approval. Group concurrent prompts only when the displayed scope covers the group. Allow once always resolves a single named call. Keep each call's identity and timeline position.

## Tool adapter requirements

- Keep a registry of tool ID, input schema, capability, risk classification, timeout, output limit and cancellation behavior. Unknown capabilities fail closed.
- Limit the built-in web reader to permitted public HTTP(S) destinations. Validate resolved addresses and the actual connection target. Reject loopback, private, link-local and metadata endpoints. Disable automatic redirects or revalidate every hop. Use isolated clients without ambient browser cookies or provider credentials. See the [OWASP SSRF prevention guide](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
- Bound redirects, response size, time, extracted text and total tool iterations. Preserve relevant source links. Keep raw page scripts and asset lists out of the normal timeline.
- Record the tool ID, outcome, decision reason, scope, and timing. Keep unredacted inputs, secrets, file contents and full prompts out of diagnostic logs.
- Check permissions outside any optional engine. An adapter that can bypass the policy module is ineligible for production use.

See [T1–T7](verification.md#planned-acceptance-tests) for the expected failure cases.
