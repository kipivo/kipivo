# 0025 — Review one-time and recurring schedules in chat

**Adopted · 2026-12-17 · P1.** Extends [local scheduling](0008-pi-and-daemon.md#background-mode), [command admission](0021-command-admission.md) and [event delivery](0022-event-delivery.md). The [delivery plan](../plans/natural-language-schedules.md) covers the contracts, migration and acceptance cases.

## Context

A user asks for the current time in two minutes. An immediate model reply cannot arrange a future delivery. A daily weather report needs the same scheduling controls, plus permission to look up fresh information when each report is due.

At `a62c689`, [chat submission](../../apps/desktop/src/features/chat/useConversation.ts) starts a run. The [built-in tool catalog](../../internal/tools/registry.go) offers search and page reads. Enabling those tools gives the model no scheduling operation. The [schedule form](../../apps/desktop/src/features/schedules/schedule-panel.tsx) accepts a five-field cron expression and a prompt. The [Go scheduler](../../internal/scheduler/scheduler.go) advances to another occurrence and starts a scheduled model run. None of these paths can deliver a single local clock reading.

## Decision

Let a user turn a draft into a **reviewed schedule** from chat or the schedule panel. Use one Go service in the mounted workspace for interpretation, confirmation, time calculation and execution. Keep the default tray owner and optional daemon. A view can close immediately after acceptance.

### Separate time, action and delivery

| Question                        | Choices                                                                                                                                                                                |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When should it run?             | Once at an instant, at fixed elapsed intervals, or on a local calendar. Keep existing cron rules available in advanced settings.                                                       |
| What should happen then?        | Display reminder text, read the local clock, or start a bounded model run with the reviewed prompt and scheduled permissions.                                                          |
| Where should the result appear? | Every occurrence has an inbox entry. A schedule created in chat also shows its status and result in the originating conversation. System notifications follow the existing preference. |

Any supported timing rule can carry any supported action. A clock reading uses the actual delivery time in the reviewed zone. Both local actions work offline in a mounted workspace with model tools disabled. They use zero model calls, worker sessions and tokens. A model job uses the [run manager](../../internal/agent/runner.go), a separate execution context and the reviewed model’s context and output limits. A blank **每次 Token 预算** adds no cumulative limit. A positive value caps input and output across the model calls of one occurrence, including tool follow-ups. Each occurrence starts with the full optional budget.

```mermaid
flowchart TD
    Draft["User submits a draft"] --> Model{"Eligible model?"}
    Model -->|Yes| Intent{"Classify the draft"}
    Model -->|No| Resolve{"Local interpretation"}
    Intent -->|Failure| Resolve
    Intent -->|Ordinary chat| Chat["Existing chat admission"]
    Resolve -->|Ordinary chat| Chat
    Resolve -->|Schedule or missing detail| Review["Review and edit"]
    Intent -->|Create| Extract["Request a preview"]
    Intent -->|Clarify, manage or unsupported| Review
    Extract --> Validate["Validate in Go or recover an editable proposal"]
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

1. **Recognize.** Classify a fresh submission with the selected model before starting chat. Use local rules when the model is unavailable or classification fails. Keep edits, regeneration, skill commands and addressed conversations on their existing paths. A model reply, tool output, attachment or scheduled result can never schedule work.
2. **Review.** Show the exact action, the first due time, zone, repeat and end conditions, missed-run policy, destination and process lifetime. Show the next three times for a continuing rule. Identify the Bot, provider, expected data access, optional token budget and missing grants for a model job. Ask for missing details. Offer ordinary chat as an explicit alternative.
3. **Confirm.** Only a separate user action can enable a schedule. Bind it to the reviewed values and current account. Save one receipt per intent. A duplicate confirmation returns the existing receipt. An expired or edited proposal needs a new review. A lost acknowledgement triggers a read before any further action.
4. **Manage.** Show the committed schedule in chat and in **定时**. Editing changes future occurrences after review. Pausing future starts, stopping a running occurrence, cancelling a schedule and deleting history have distinct effects.

### Limit the model to a proposal

The [composer](../../apps/desktop/src/features/schedules/useChatSchedule.ts) uses the same path for **Send** and Enter. [Model translation](../../internal/agent/schedule_intent.go) runs on submission and may incur charges. The **定时** button opens the manual editor without a request. [Local recognition](../../internal/scheduler/interpret.go) remains available offline. An exact retry after an unconfirmed chat submission reuses the original request ID and skips classification.

1. Send a tool-free `schedule_intent` request with the draft, reference time, weekday and zone. Exclude history, attachments, instructions from the Bot and ambient tools. The classifier has an eight-second deadline. The `web` label is a hint for immediate chat. It can offer setup while preserving the draft and never grants access or creates a task. Only `create` authorizes a second request. An ordinary question, missing information, management request or unsupported operation stops here.
2. Request `schedule_preview` from the same model. A tool-capable model can propose exactly one `preview_schedule` call. A text-only model supplies the same arguments as JSON. This private tool has no side effects and never appears in a chat or scheduled run. Record usage for each request separately. Both requests share a 45-second deadline.
3. [Validate](../../internal/scheduler/translation.go) the shape and quoted spans, check recognizable time constraints and resolve the schedule against the original clock. Go supplies ownership, destination, model and grants. Only the user can add a per-occurrence budget in the editor. A model can misinterpret free-form text. Only an explicit confirmation of the displayed preview can commit the schedule. A failed classification falls back to the local decision using the original reference clock. After a create decision, failed extraction can recover a local proposal or ask for clarification. Cancellation and stale replies preserve the draft and stop submission.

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

Without a configured model, confirm a two-minute clock reading, close the window and cross the deadline twice. Expect one result, no model call and no next due time. Run two daily reports and revoke the scheduled search grant between them. The second must show the reason it could not run. Exercise [the failure matrix](../plans/natural-language-schedules.md#acceptance-cases) in both ownership modes.

Revisit process ownership if users require delivery while every local owner is stopped. Revisit the parser after collecting consented, redacted examples of unsupported language. Revisit delivery authority before adding external recipients or cross-account execution.
