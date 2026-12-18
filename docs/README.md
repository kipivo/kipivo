# Kipivo engineering guides

[Run Kipivo](../README.md#local-development) · [Architecture](../ARCHITECTURE.md) · [Roadmap](../ROADMAP.md) · [Decisions](adr/README.md)

Start with the [0.1.23 candidate record](verification/0.1.23.md) for tested behavior, the [0.1.0 implementation archive](archive/0.1.0.md) for the original baseline and the [0.1.x roadmap](../ROADMAP.md) for what remains. Source revisions, observed gaps and acceptance results have separate records.

## Delivery plans

**Plan execution** · [Durable plan tasks, artifacts and checkpoints](task-execution.md) · [Phases and acceptance cases](plans/task-execution.md) · [Local verification](verification/task-execution.md)

**Task decisions** · [Resume](adr/0010-durable-plan-tasks.md) · [Replay after edits](adr/0011-plan-replay.md) · [Task Center, Run Explorer and Compare](adr/0012-workspace-task-center.md) · [P0–P3 priorities and verification criteria](adr/0012-workspace-task-center.md#delivery-order)

**Natural-language schedules · available** · [One-time and recurring schedules in chat](adr/0025-scheduling-in-chat.md) · [Timing, delivery and acceptance cases](plans/natural-language-schedules.md)

**Runtime boundaries · proposed** · [Trusted, agent, live and plugin runtimes](adr/0028-runtime-boundaries-and-capabilities.md) · [Implementation plan](plans/runtime-boundaries.md)

Start with the [patch sequence](../ROADMAP.md#patch-sequence) for dependencies and status. The [0.1.1 checklist](plans/0.1.1.md) preserves the original reliability requirements.

| Target        | Implementation plan                                                                 | First check                                                                          |
| ------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 0.1.7         | [Sign-out, deletion and release acceptance](plans/0.1.7.md)                         | Reproduce credential deletion and file cleanup failures in isolated stores.          |
| 0.1.8         | [Desktop refactoring and workspace layout](plans/0.1.8.md)                          | Record existing behavior before moving a component or effect.                        |
| 0.1.9         | [Conversation recovery and rendering](plans/0.1.9.md)                               | Hold an acknowledgment and deliver a gap in an active run.                           |
| 0.1.10–0.1.15 | [Models, research, Bots, schedules, accounts and packaging](plans/0.1.10-0.1.15.md) | Review the prerequisite and release decision for each feature before implementation. |
| 0.1.16–0.1.18 | [Workspaces, email recovery and onboarding](verification/0.1.18.md)                 | Start with two accounts and an isolated mail receiver.                               |
| 0.1.19        | [Dedicated Keychain and sign-in recovery](verification/0.1.19.md)                   | Test access denial, retry and sign-out with a disposable keychain.                   |
| 0.1.20–0.1.23 | [Google, GitHub and desktop sign-in](verification/0.1.23.md)                        | Check web redirects, desktop cancellation and safe linking.                          |

The following guides retain the original phase and case IDs so older reviews and tests still resolve.

| Scope                   | Design and implementation references                                                                                         | Checks                                                                                                                | User journeys                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Desktop and build       | [Launcher, theme and packaging](plans/foundation.md#track-01a--desktop-and-build)                                            | [R3, R6, R7, R10](verification.md#phase-01--regression-checks)                                                        | [E01–E04, E07](e2e/foundation.md)             |
| API and PostgreSQL      | [Foundation](plans/foundation.md#track-01b--api-and-postgresql)                                                              | [R1, R2, R4, R5, R8, R9](verification.md#phase-01--regression-checks) · [PostgreSQL faults](verification/postgres.md) | [E05–E07](e2e/foundation.md#e05-http-routing) |
| Conversation contracts  | [Decision walkthrough](plans/contracts.md)                                                                                   | [D1–D5](verification.md#phase-02--design-checks)                                                                      | Design review only                            |
| Local chat              | [Store, send, recover and branch](plans/local-chat.md) · [Recovery plan](../ROADMAP.md#conversation-recovery)                | [C1–C11](verification.md#phase-1--local-conversation)                                                                 | [E08–E12](e2e/local-chat.md)                  |
| Web research            | [Authorize, dispatch and cite](plans/research.md) · [Live integration](../ROADMAP.md#research)                               | [T1–T7](verification.md#phase-2--tools)                                                                               | [E13–E16](e2e/research.md)                    |
| Workspaces and services | [Bots](../ROADMAP.md#bot-context) · [Scheduling](../ROADMAP.md#scheduled-runs) · [Accounts](../ROADMAP.md#accounts-and-sync) | [B1–B3, S1–S3, A1–A3](verification.md#phases-3-through-5)                                                             | [E17–E20](e2e/later.md)                       |

## Design by responsibility

| Question                                                    | Guides                                                                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| What appears on screen and how does it respond?             | [Desktop](desktop.md) · [Design system](design-system.md) · [Feature interactions](interactions.md)                                   |
| Which messages survive a restart or enter the next request? | [Storage](storage.md) · [Conversation versions](conversations.md) · [Context](context.md)                                             |
| What owns an active response?                               | [Run lifecycle and IPC](runtime.md) · [Providers](providers.md) · [Recovery](errors.md)                                               |
| What can leave the device?                                  | [Security](security.md) · [Tool permissions](permissions.md) · [Account API](api.md)                                                  |
| What counts as evidence?                                    | [Verification](verification.md) · [E2E standard](e2e.md) · [Measurements](observability.md) · [December review](review-2026-12-14.md) |

## Follow a change

For a change to **Allow once**, start with the [visible decision](interactions.md#research-and-approvals). Check how the [grant matches one call](permissions.md#grant-identity), then use [T2](verification.md#phase-2--tools) for duplicates and expiry. In [E14](e2e/research.md#e14-single-call-consent), prove that the second search waits. Compare with [E13](e2e/research.md#e13-one-research-turn), where the turn grant permits all five matching calls. [Record the result](e2e.md#result-record) for each surface.

## Vocabulary

- A **conversation** holds the user-visible history. A Better Auth **session** authenticates an account.
- A **branch** is the ancestry of a selected message. Answer versions share an input and belong to different runs.
- A **run** starts with one send or regeneration. It can include several model requests and tool calls. A new user turn creates a new run.
- A **Bot** groups instructions, model defaults, and enabled capabilities. A **provider** connects to a model service.
- A **provider request** is one outbound model operation within a run. The **context** is the bounded content selected for that operation.
- A **tool call** is one proposed operation. An **approval** records a decision on that operation. A **grant** allows matching operations within a defined scope.
- A **subscription** streams updates to one view. A run can outlive every subscription while the application process is alive.

## Keeping the plan accurate

The [roadmap](../ROADMAP.md) owns delivery status. When [closing a patch](../ROADMAP.md#closing-a-patch), preserve the earlier archive and add a dated record for the new revision. Link to tests or a reproducible manual check. For a new interaction, link the control to a journey and record what must remain unchanged on cancellation or failure. Keep the actual interface in generated bindings or server types. When the interface changes, update the corresponding guide and failure cases. A proposed operation in a guide is never proof that a client can call it today.

Use the [contributor guide](../AGENTS.md) for workspace conventions and the [root commands](../README.md#common-commands) for local checks.
