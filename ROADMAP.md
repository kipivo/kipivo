# Kipivo Next roadmap

[0.1.0 archive](docs/archive/0.1.0.md) · [Current verification](docs/verification/0.1.x.md) · [User journeys](docs/e2e.md) · [Engineering guides](docs/README.md)

**Current baseline** — The [0.1.0 archive](docs/archive/0.1.0.md) is historical. Commits `43ab565` through `a890305` implement work across `0.1.1`–`0.1.6` on `next`. The manifests still declare `0.1.0`.

**Current focus** — Verify the integration fixes and close the remaining native journeys in [0.1.7 acceptance](docs/verification/0.1.x.md). Checked items below have implementation and automated evidence. Full release qualification remains separate.

## Patch sequence

Stay on `0.1.x`. Increment the numeric patch component for each release, including `0.1.9` → `0.1.10`. Only `0.1.0` is recorded as a source baseline. The following versions identify planned scope. The original phase and track numbers in the design guides are historical references.

| Target                          | User outcome                                                                          | Required evidence                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [0.1.1](docs/plans/0.1.1.md)    | Stop or quit safely, delete data durably and see accurate tool and attachment limits. | [G1–G5](docs/archive/0.1.0.md#observed-gaps) regression cases, including replay after deletion and zero dispatch after expiry.                                                          |
| [0.1.2](#research)              | Complete one real research turn with a configured provider.                           | [E09](docs/e2e/local-chat.md#e09-model-setup), [E13–E16](docs/e2e/research.md) and one opt-in live transport check.                                                                     |
| [0.1.3](#conversation-recovery) | Switch conversations, resume work and inspect an older answer without losing state.   | [G6](docs/archive/0.1.0.md#findings-from-code-inspection), [E08–E12](docs/e2e/local-chat.md), [E16](docs/e2e/research.md#e16-tool-order-and-sources) after branch switches and restart. |
| [0.1.4](#bot-context)           | Know which files, memories and instructions a Bot will use.                           | [E15](docs/e2e/research.md#e15-revoking-a-bot-grant) across named Bots and [E17](docs/e2e/later.md#e17-personal-data).                                                                  |
| [0.1.5](#scheduled-runs)        | Grant, pause, cancel and inspect scheduled work independently of chat.                | [G7](docs/archive/0.1.0.md#findings-from-code-inspection), [E18](docs/e2e/later.md#e18-scheduled-runs) with a controlled clock, restarts and a failed claim.                            |
| [0.1.6](#accounts-and-sync)     | Sign out, revoke access and reconcile one optional preference across two profiles.    | [E19–E20](docs/e2e/later.md#e19-account-access) with reversed, duplicate and late deliveries.                                                                                           |
| [0.1.7](#repeatable-acceptance) | Repeat the full supported workflow on a clean candidate.                              | [E01–E07](docs/e2e/foundation.md), all applicable [E08–E20](docs/e2e.md) and a recorded release decision.                                                                               |

Each patch includes its own tests and [release checks](#closing-a-patch). The table identifies the primary journeys for planning. Any earlier defect that affects a candidate stays visible until its regression passes.

## Research

- [x] Resolve capabilities for the saved provider and selected model. Show unsupported tools before sending. Verify the actual request emitted through the [provider bridge](apps/desktop/provider_bridge.go).
- [x] Connect a search service and a bounded public-page reader to the [Go runtime](apps/desktop/main.go). Keep fixtures selectable only for explicit test use. Distinguish offline, blocked, failed and empty results.
- [x] Exercise one-call, whole-turn and per-Bot decisions. Two searches and three reads need one explicit group approval. A follow-up asks again unless an active Bot grant covers it. Denied calls dispatch zero requests.
- [x] Persist call IDs, chronological tool outcomes and validated sources with the answer. Reopen the completed turn without dispatching again. Follow the [research contract](docs/plans/research.md).

## Conversation recovery

- [ ] Scope drafts, scroll position, selected Bot, branch and run subscriptions to the conversation. Keep an idempotency key for retries of the same intent only. Exercise identical text in two conversations.
- [ ] Rebuild the visible timeline from the selected answer. Handle duplicate and missing events, rapid switching, Stop and a lost acknowledgment. Reopen the same branch with the API and provider offline.
- [ ] Split the [chat panel](apps/desktop/src/features/chat/LocalConversationsPanel.tsx) along these boundaries. Cover the composer, answer actions and tool timeline with interaction tests before moving them. Keep persistence and cancellation in Go.

## Bot context

- [ ] Show the selected Bot, attachment scope, included text and any omitted content. Budget the selected content against the actual model window. Test a marker beyond byte 1024, an oversized file and a smaller model.
- [ ] Check memory, search, attachment and grant isolation across two Bots. After removal, verify the next request, derived data and restored history against the [retention policy](docs/storage.md#data-lifecycle).
- [ ] Keep extensions disabled by default. Run a fixture through the same policy and cancellation path before considering third-party execution.

## Scheduled runs

- [x] Load saved providers before the first scheduler tick. Offer separate scheduled grants and revocation. An interactive grant alone must produce a blocked occurrence with a reason.
- [x] Distinguish a duplicate occurrence from a storage error. Preserve the due occurrence on a failed claim, reconcile interrupted runs and avoid replaying an uncertain external effect.
- [x] Cancel a running occurrence from its history without pausing the schedule. Validate ownership and persist the terminal state before closing the database.
- [ ] Connect notifications to occurrence history. Test pause, missed runs, sleep, time zone changes and restart. Execution stops with the desktop process.

## Accounts and sync

- [ ] Exercise packaged sign-in, expiry, revocation and offline sign-out recovery. Preserve local history and ignore stale account responses.
- [x] Extend the deletion rule from `0.1.1` to a per-account offline queue with stable operation IDs. Present both versions on conflict. Apply the confirmed theme only to the opted-in profile.
- [ ] Run the two-profile replay matrix against an isolated API. Verify that conversations, files, provider credentials and tool grants stay local.

## Repeatable acceptance

- [x] Add [Go and Chromium checks](docs/e2e.md) and a [macOS package smoke test](tools/native-smoke.swift).
- [ ] Run the same controlled clock, profile and provider scenarios through both native windows and verify first paint and OS behavior.
- [ ] Exercise the [launcher matrix](docs/e2e/foundation.md#e07-launcher-matrix), [PostgreSQL faults](docs/verification/postgres.md) and [clean candidate build](docs/verification.md#candidate-snapshot). Compare cold start and artifact size against the archived baseline on the same architecture.
- [ ] Record results by build, OS, case and surface. Keep unrun variants and known limits visible in the release decision.

## Closing a patch

1. Set the same `0.1.x` version in [package.json](apps/desktop/package.json) and [mygo.json](apps/desktop/mygo.json) when preparing the candidate. Verify the reported version, generated files, bundle identifier and signature on that build.
2. Run `bun run check`, the affected regression cases and all applicable [acceptance checks](docs/e2e.md#decision). Record each surface independently. A missing required result keeps the candidate open.
3. Archive the implemented scope, revision, evidence, limitations and deferred case IDs under `docs/archive/<version>.md`. Link it here, carry unresolved work forward and mark a release published only with release evidence.

A background daemon, hosted runs, conversation sync and shipping a Pi worker require separate product decisions. Revisit the [architecture](ARCHITECTURE.md#what-would-change-this-design) when a concrete use case justifies them.
