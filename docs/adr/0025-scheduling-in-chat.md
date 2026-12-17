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

Any supported timing rule can carry any supported action. A clock reading uses the actual delivery time in the reviewed zone. Both local actions work offline in a mounted workspace with model tools disabled. They use zero model calls, worker sessions and tokens. A model job uses the [run manager](../../internal/agent/runner.go), a separate execution context and a fresh budget for each occurrence.

```mermaid
flowchart TD
    Draft["User submits a draft"] --> Resolve{"Local interpretation"}
    Resolve -->|Ordinary chat| Chat["Existing chat admission"]
    Resolve -->|Schedule or missing detail| Review["Review and edit"]
    AI["Explicit AI scheduling"] --> Intent{"Classify the draft"}
    Intent -->|Create| Extract["Request one preview or text JSON"]
    Intent -->|Other| Decide["Clarify or open management"]
    Extract --> Validate["Validate arguments in Go"]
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

1. **Recognize.** On a direct user submission, resolve explicit scheduling language locally before starting a chat run. Offer the structured editor and an explicit AI action for uncommon wording. Keep ordinary questions, message edits, regeneration, skill commands and addressed conversations on their existing paths. A model reply, tool output, attachment or scheduled result can never schedule work.
2. **Review.** Show the exact action, the first due time, zone, repeat and end conditions, missed-run policy, destination and process lifetime. Show the next three times for a continuing rule. Identify the Bot, provider, expected data access, spending limit and missing grants for a model job. Ask for missing details. Offer ordinary chat as an explicit alternative.
3. **Confirm.** Only a separate user action can enable a schedule. Bind it to the reviewed values and current account. Save one receipt per intent. A duplicate confirmation returns the existing receipt. An expired or edited proposal needs a new review. A lost acknowledgement triggers a read before any further action.
4. **Manage.** Show the committed schedule in chat and in **定时**. Editing changes future occurrences after review. Pausing future starts, stopping a running occurrence, cancelling a schedule and deleting history have distinct effects.

### Limit the model to a proposal

The [composer](../../apps/desktop/src/features/schedules/useChatSchedule.ts) distinguishes two actions. Pressing **Send** uses [local recognition](../../internal/scheduler/interpret.go) with zero classification calls. An ambiguous duration such as one and a half hours can be completed manually. Choosing **定时 · AI** or **用 AI 识别原文** invokes [model translation](../../internal/agent/schedule_intent.go) for that draft only.

1. Send a tool-free `schedule_intent` request with the draft, reference time, weekday and zone. Exclude history, attachments, instructions from the Bot and ambient tools. Only `create` authorizes a second request. An ordinary question, missing information, management request or unsupported operation stops here.
2. Request `schedule_preview` from the same model. A tool-capable model can propose exactly one `preview_schedule` call. A text-only model supplies the same arguments as JSON. This private tool has no side effects and never appears in a chat or scheduled run. Record usage for each request separately. Both requests share a 45-second deadline.
3. [Validate](../../internal/scheduler/translation.go) the shape and quoted spans, check recognizable time constraints and resolve the schedule against the original clock. Go supplies ownership, destination, model, grants and budget. A model can misinterpret free-form text. Only an explicit confirmation of the displayed preview can commit the schedule. Failed or cancelled interpretation preserves the draft and never sends it as chat.

### Keep one execution owner

The owner computes the next due instant, claims each automatic occurrence once and advances or consumes the rule in the same SQLite transaction. Local delivery commits in that transaction. A model occurrence has a durable link to its admitted run before worker launch. Reconcile an interrupted handoff from stored facts. Close a scheduled model stream after two minutes without any text or tool proposal. A failure to observe a run can only reattach to the same run ID. Never repeat an uncertain external action automatically.

Use the [scheduled permission scope](../permissions.md#grant-identity) on every model dispatch. Confirming a schedule cannot enable provider tools, promote an interactive grant or authorize a new destination. Show a blocked occurrence when access is missing. [Scheduled plans and published artifacts](0015-artifact-publication.md#recurring-plans) require separate authorization.

Keep the original conversation's [message tree](0004-message-branches.md) intact. A scheduled card is a view of the occurrence. It never selects a branch, occupies the origin's active run slot or silently enters future model context. Deleting that conversation removes its dependent schedules and results. A panel-created schedule has workspace scope and discloses that lifetime at review.

### Delivery order

Start with clock correctness and atomic claims. Deliver the complete two-minute reminder flow in chat next. Add calendar and interval rules for local actions, then reuse those rules for scheduled model work. Explicit model translation covers additional wording without introducing a paid request on ordinary sends. The [release gates](../plans/natural-language-schedules.md#delivery-order) apply independently.

## Alternatives and consequences

- A sleeping chat run ties up execution state, loses its deadline on exit and couples a local reminder to model availability.
- Turning every request into cron loses the year of a one-time request and the anchor of an elapsed interval. The [baseline probes](../plans/natural-language-schedules.md#observed-boundaries) show both failures.
- A model tool that creates schedules directly makes future spending depend on model behavior and excludes text-only models. A reviewed proposal adds a confirmation step and keeps the user's choices inspectable.
- A second timer in the WebView or an OS service introduces another owner. Reusing the current owner means execution can be late after sleep or a full quit. A system alert remains best effort.

## Compatibility

Opening a profile migrates its SQLite store to [v22](../../internal/storage/sqlite/schedule_migration.go). A v21 binary refuses the upgraded profile. Use a compatible build or restore an independently verified pre-upgrade copy before reverting. Local RPC v5 requires matching GUI, CLI and daemon versions. Existing cron configurations and history retain their original ownership.

## Verification and revisit

With tools disabled, confirm a two-minute clock reading, close the window and cross the deadline twice. Expect one result, no model call and no next due time. Run two daily reports and revoke the scheduled search grant between them. The second must show the reason it could not run. Exercise [the failure matrix](../plans/natural-language-schedules.md#acceptance-cases) in both ownership modes.

Revisit process ownership if users require delivery while every local owner is stopped. Revisit the parser after collecting consented, redacted examples of unsupported language. Revisit delivery authority before adding external recipients or cross-account execution.
