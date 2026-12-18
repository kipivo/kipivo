# 0025 — Review one-time and recurring schedules in chat

**Adopted · 2026-12-17 · P1.** Extends [local scheduling](0008-pi-and-daemon.md#background-mode), [command admission](0021-command-admission.md) and [event delivery](0022-event-delivery.md). The [delivery plan](../plans/natural-language-schedules.md) covers the contracts, migration and acceptance cases.

## Context

A user asks for the current time in two minutes. An immediate model reply cannot arrange a future delivery. A daily weather report needs the same scheduling controls, plus permission to look up fresh information when each report is due.

At `a62c689`, [chat submission](../../apps/desktop/src/features/chat/useConversation.ts) starts a run. The [built-in tool catalog](../../internal/tools/registry.go) offers search and page reads. Enabling those tools gives the model no scheduling operation. The [schedule form](../../apps/desktop/src/features/schedules/schedule-panel.tsx) accepts a five-field cron expression and a prompt. The [Go scheduler](../../internal/scheduler/scheduler.go) advances to another occurrence and starts a scheduled model run. None of these paths can deliver a single local clock reading.

## Decision

Let a user turn a chat message or manual form into a **reviewed schedule**. Pi in Bun interprets natural language and proposes fields. One Go service in the mounted workspace checks the source, resolves timing, obtains confirmation and owns execution. Keep the default tray owner and optional daemon. A view can close immediately after acceptance.

### Separate time, action and delivery

| Question                        | Choices                                                                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When should it run?             | Once at an instant, at fixed elapsed intervals, or on a local calendar. Keep existing cron rules available in advanced settings.                                                       |
| What should happen then?        | Display reminder text, read the local clock, or start a bounded model run with the reviewed prompt and scheduled permissions.                                                          |
| Where should the result appear? | Every occurrence has an inbox entry. A schedule created in chat also shows its status and result in the originating conversation. System notifications follow the existing preference. |

Any supported timing rule can carry any supported action. A clock reading uses the actual delivery time in the reviewed zone. Both local actions work offline in a mounted workspace with model tools disabled. They use zero model calls, worker sessions and tokens. A model job uses the [run manager](../../internal/agent/runner.go), a separate execution context and the reviewed model’s context and output limits. A blank **每次 Token 预算** adds no cumulative limit. A positive value caps input and output across the model calls of one occurrence, including tool follow-ups. Each occurrence starts with the full optional budget.

```mermaid
flowchart TD
    Draft["User submits a plain message"] --> Model{"Chat model"}
    Model -->|Tool calling| Pi{"Normal Pi turn"}
    Pi -->|Chat or search| Answer["Continue regular chat"]
    Pi -->|propose_schedule| Validate["Verify source and fields in Go"]
    Model -->|Text only| Intent{"One isolated routing request"}
    Model -->|Offline| Resolve{"Local interpretation"}
    Intent -->|Failure| Resolve
    Intent -->|Ordinary chat| Chat["Existing chat admission"]
    Resolve -->|Ordinary chat| Chat
    Resolve -->|Schedule or missing detail| Review["Review and edit"]
    Intent -->|Create with fields| Validate
    Intent -->|Clarify, manage or unsupported| Review
    Validate --> Review
    Form["Schedule panel"] --> Review
    Review -->|Explicit confirmation| Save["Commit schedule and receipt"]
    Save -->|When due| Claim{"Claim one occurrence"}
    Claim -->|Reminder or clock| Local["Store local result"]
    Claim -->|Model job| Policy{"Scheduled access and budget"}
    Policy -->|Allowed| Run["Admit isolated run"]
    Policy -->|Denied| Block["Store blocked reason"]
    Local --> Inbox["One inbox record"]
    Run --> Inbox
    Block --> Inbox
    Inbox -->|Chat origin| Card["Show in the same conversation"]
```

### Make creation a deliberate action

1. **Recognize.** For a fresh plain submission, let a tool-capable chat model decide during its first turn. For text-only chat, obtain an isolated suggestion before admission. Use local rules when classification is unavailable. Keep edits, regeneration, skill commands and addressed conversations on their existing paths. A model reply, tool output, attachment or scheduled result can never schedule work.
2. **Review.** Show the exact action, the first due time, zone, repeat and end conditions, missed-run policy, destination and process lifetime. Show the next three times for a continuing rule. Identify the Bot, provider, expected data access, optional token budget and missing grants for a model job. Ask for missing details. Offer ordinary chat for a draft that has yet to be sent. Dismissing a proposal from an accepted turn leaves that turn and any subsequent draft intact.
3. **Confirm.** Only a separate user action can enable a schedule. Bind it to the reviewed values and current account. Save one receipt per intent. A duplicate confirmation returns the existing receipt. An expired or edited proposal needs a new review. A lost acknowledgement triggers a read before any further action.
4. **Manage.** Show the committed schedule in chat and in **定时**. Editing changes future occurrences after review. Pausing future starts, stopping a running occurrence, cancelling a schedule and deleting history have distinct effects.

### Limit the model to a proposal

The [composer](../../apps/desktop/src/features/schedules/useChatSchedule.ts) uses the same path for **Send** and Enter. The **定时** button opens the manual editor without a request. An exact retry after a lost chat acknowledgement reuses the original request ID, time zone and routing choice.

**Tool-capable chat.** Pi sees the normal authorized conversation. The initial request includes a clock and [proposal schema](../../packages/pi-worker/src/pi-schedule.ts) in its token estimate. Ordinary chat needs no separate classification request. Immediate lookups keep the usual search permissions and follow-up. A `propose_schedule` call must be the sole tool call on the first turn. Pi ends the turn after validation. [The host](../../internal/agent/schedule_proposal.go) never dispatches this proposal as an executable tool. A malformed candidate can require manual clarification. An interrupted or mixed tool response cannot start another request or create a schedule.

Only a successfully completed run can expose a draft. The workspace keeps the arguments in memory for up to 15 minutes and exposes an opaque ID for the same Bot, selected leaf and revision. [Go checks](../../internal/scheduler/chat_proposal.go) the original submitted text. For a follow-up, only the action text may also come from the immediately preceding eligible user turn still in context. Timing, zone and end evidence must come from the current turn. Dismissal, a branch change or owner restart invalidates the draft. Review IDs expire after five minutes or at the first due instant, whichever comes first. All edits from one chat proposal share one schedule identity.

**Text-only chat and isolated entry points.** The [isolated path](../../internal/agent/schedule_intent.go) may incur one extra model charge. [Local recognition](../../internal/scheduler/interpret.go) remains available offline.

1. For an isolated intent check, send one `schedule_intent` request with the submitted draft, reference time, weekday and zone. The deadline is 16 seconds. Omit history, attachments, Bot instructions and ambient tools. Use the current model by default. A workspace can choose a separate model for this request and conversation-reference suggestions under **模型 → 意图识别模型**. An unavailable override falls back locally without contacting another service.
2. [Pi in Bun](../../packages/pi-worker/src/pi-schedule.ts) supplies the multilingual instructions, examples and schema. A text model returns JSON. A tool-capable router returns one private `route_message` call. The same decision carries a preview only for `create`. The other routes are `chat`, `web`, `manage`, `clarify` and `unsupported`. A web hint can offer setup while preserving the draft. It grants no access.
3. An unavailable classifier can use the [offline grammar](../../internal/scheduler/offline_grammar.go). An incomplete create decision recovers a local proposal or asks for clarification. Cancellation and stale replies stop submission.

**Shared safeguards.** [Go validates](../../internal/scheduler/translation.go) the shape, verbatim evidence and recognizable time constraints against the original clock. The owner supplies identity, destination, the execution model and grants. Only the user can add a per-occurrence budget. Only explicit confirmation of the displayed review commits the schedule.

### Keep one execution owner

The owner computes the next due instant, claims each automatic occurrence once and advances or consumes the rule in the same SQLite transaction. Local delivery commits in that transaction. A model occurrence has a durable link to its admitted run before worker launch. Reconcile an interrupted handoff from stored facts. Close a scheduled model stream after two minutes without any text or tool proposal. A failure to observe a run can only reattach to the same run ID. Never repeat an uncertain external action automatically.

Use the [scheduled permission scope](../permissions.md#grant-identity) on every model dispatch. Confirming a schedule cannot enable provider tools, promote an interactive grant or authorize a new destination. Show a blocked occurrence when access is missing. [Scheduled plans and published artifacts](0015-artifact-publication.md#recurring-plans) require separate authorization.

Live reports require a model with tool calling, an independent scheduled search grant and evidence from that occurrence. Currency conversions such as `200日元是多少人民币` require a search even if extraction omits the live flag. If the model lacks tools, prompt for a switch and require a fresh review. Older reviewed definitions that lack the required search scope stop before dispatch.

Keep the original conversation's [message tree](0004-message-branches.md) intact. A scheduled card is a view of the occurrence. It never selects a branch, occupies the origin's active run slot or silently enters future model context. Deleting that conversation removes its dependent schedules and results. A panel-created schedule has workspace scope and discloses that lifetime at review.

### Delivery order

Start with clock correctness and atomic claims. Deliver the complete two-minute reminder flow in chat next. Add calendar and interval rules for local actions, then reuse those rules for scheduled model work. Automatic model classification covers free-form requests, including phrasing outside the local grammar. The [release gates](../plans/natural-language-schedules.md#delivery-order) apply independently.

## Alternatives and consequences

- A sleeping chat run ties up execution state, loses its deadline on exit and couples a local reminder to model availability.
- Turning every request into cron loses the year of a one-time request and the anchor of an elapsed interval. The [baseline probes](../plans/natural-language-schedules.md#observed-boundaries) show both failures.
- A model tool that creates schedules directly makes future spending depend on model behavior and excludes text-only models. A reviewed proposal adds a confirmation step and keeps the user's choices inspectable.
- A second timer in the WebView or an OS service introduces another owner. Reusing the current owner means execution can be late after sleep or a full quit. A system alert remains best effort.

## Compatibility

Opening a profile migrates its SQLite store to [v23](../../internal/storage/sqlite/schedule_migration.go). Prior revisions retain their approved values because the old format did not record whether the user entered the amount. Builds through v22 refuse the upgraded profile. Use a compatible build or restore an independently verified pre-upgrade copy before reverting. Local RPC v5 requires matching GUI, CLI and daemon versions. Existing cron configurations and history retain their original ownership.

## Verification and revisit

[Exercise the native turn](../../internal/scheduler/chat_proposal_test.go) with an ordinary reply, a multilingual follow-up and an immediate search. Check that no extra routing request is made and a stale proposal cannot be confirmed. [Verify the desktop bridge](../../apps/desktop/chat_proposal_test.go) with a loopback stream and temporary profile.

Without a configured model, confirm a two-minute clock reading, close the window and cross the deadline twice. Expect one result, no model call and no next due time. Run two daily reports and revoke the scheduled search grant between them. The second must show the reason it could not run. Exercise [the failure matrix](../plans/natural-language-schedules.md#acceptance-cases) in both ownership modes.

Revisit process ownership if users require delivery while every local owner is stopped. Revisit the parser after collecting consented, redacted examples of unsupported language. Revisit delivery authority before adding external recipients or cross-account execution.
