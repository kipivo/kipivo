# Kipivo roadmap

[0.1.0 archive](docs/archive/0.1.0.md) · [Integration checks](docs/verification/0.1.x.md) · [User journeys](docs/e2e.md) · [Delivery plans](docs/README.md#delivery-plans)

**Current candidate · 2026-12-15** — Next desktop is at `0.1.23`. This [candidate](docs/verification/0.1.23.md) combines four OAuth milestones and keeps [Keychain recovery](docs/verification/0.1.19.md). No release has been published.

**Next up** — Validate real Google and GitHub consent on web and macOS with separately registered test clients. Check sleep, notification routing and switching profiles during a run. Verify mail delivery with the deployment provider before enabling recovery.

## Patch sequence

Stay on `0.1.x`, including the transition from `0.1.9` to `0.1.10`. These numbers track scope. Only the [0.1.0 source baseline](docs/archive/0.1.0.md) has an archive. A commit identifies implementation work. A checked item below also has automated evidence. Publishing requires a separate decision for a specific build.

### Implementation so far

| Target                          | Implemented on Next                                                                                  | Evidence to carry forward                                                                                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [0.1.1](docs/plans/0.1.1.md)    | `43ab565` added shutdown handling, durable file cleanup, preference tombstones and model safeguards. | [G1–G5](docs/archive/0.1.0.md#observed-gaps). File removal feedback is covered in 0.1.7.                                           |
| [0.1.2](#research)              | `917a0ca` connected live search, public reads and stored tool events.                                | [E09](docs/e2e/local-chat.md#e09-model-setup), [E13–E16](docs/e2e/research.md) and an opt-in live check.                           |
| [0.1.3](#conversation-recovery) | `081f172` separated the composer and timeline views and scoped drafts to threads.                    | [G6](docs/archive/0.1.0.md#findings-from-code-inspection), [E08–E12](docs/e2e/local-chat.md) and E16 across branches.              |
| [0.1.4](#bot-context)           | `e3c6cc3` budgeted attachment text against the selected model window.                                | [E15](docs/e2e/research.md#e15-revoking-a-bot-grant) and [E17](docs/e2e/later.md#e17-personal-data) across two Bots.               |
| [0.1.5](#scheduled-runs)        | `5ea77a9` addressed startup order, occurrence claims, cancellation and separate scheduled grants.    | [G7](docs/archive/0.1.0.md#findings-from-code-inspection) and [E18](docs/e2e/later.md#e18-scheduled-runs) with a controlled clock. |
| [0.1.6](#accounts-and-sync)     | `a890305` added durable, account-scoped preference replay and conflict tests.                        | [E19–E20](docs/e2e/later.md#e19-account-access) in two isolated packaged profiles.                                                 |

### Next patches

| Target                                                    | User outcome                                                                          | Prerequisite and decisive check                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [0.1.7](docs/plans/0.1.7.md)                              | Understand sign-out failures, confirm deletion and retry file cleanup.                | Reproduce failures first. Run E17, E19 and E20 across restart and close [candidate acceptance](#repeatable-acceptance).                   |
| [0.1.8](docs/plans/0.1.8.md)                              | Work in a conversation sidebar, a dedicated chat area and a settings view.            | Preserve the 0.1.7 controls through small extractions. Then test window sizes, keyboard navigation and a running chat.                    |
| [0.1.9](docs/plans/0.1.9.md)                              | Read formatted answers and resume a draft or interrupted stream safely.               | Use the extracted chat state. E10–E12 and E16 must preserve request counts, branch, scroll and event order.                               |
| [0.1.10](docs/plans/0.1.10-0.1.15.md#model-management)    | Discover models, test a connection, choose defaults and inspect usage.                | Freeze run inputs first. E09 and E12 must distinguish a settings change from a new generation.                                            |
| [0.1.11](docs/plans/0.1.10-0.1.15.md#research-controls)   | Choose approval scope and inspect tools and sources per answer.                       | Use model capabilities and ordered replay. E13–E16 must preserve consent, order and zero dispatch on denial.                              |
| [0.1.12](docs/plans/0.1.10-0.1.15.md#bot-workspaces)      | Manage each Bot's model, memory and files and preview included context.               | Reuse cleanup and grant checks. Compare the preview and actual request for two Bots in E15 and E17.                                       |
| [0.1.13](docs/plans/0.1.10-0.1.15.md#scheduled-work)      | Inspect a notification, recover after sleep and retry a failed occurrence explicitly. | Separate scheduled permissions from chat. E18 must show one automatic start per due key.                                                  |
| [0.1.14](docs/plans/0.1.10-0.1.15.md#account-devices)     | Review devices, revoke a session and reconcile the opted-in theme.                    | Build on safe sign-out. Verify E06 and E19–E20 with two packaged profiles and an isolated API.                                            |
| [0.1.15](docs/plans/0.1.10-0.1.15.md#release-and-updates) | Check patch order and build a signed local Next package.                              | Verify both manifests, bundle identity, architecture, signature and DMG checksum.                                                         |
| [0.1.16](docs/adr/0007-account-workspaces.md)             | Start each account with its own local workspace.                                      | Sign out, switch users or service origins, then return to the first account. Check drafts, attachments, Bots, grants, keys and schedules. |
| [0.1.17](docs/api.md#email-verification-and-recovery)     | Verify email, recover a password and identify other logins.                           | Exercise Resend, SMTP and password-only mode and verify that resetting a password revokes existing sessions.                              |
| [0.1.18](docs/providers.md#first-launch)                  | Connect a provider and open the first conversation.                                   | Discover or enter a model, save a profile default, start a conversation and count zero generations before Send.                           |
| [0.1.19](docs/verification/0.1.19.md)                     | Recover from a Keychain refusal without creating another account.                     | Confirm session restoration across launches, profile isolation and refusal handling on macOS.                                             |
| [0.1.20](docs/api.md#google-and-github-sign-in)           | Enable Google and GitHub independently.                                               | Reject partial settings and expose only provider names and the email-code flag.                                                           |
| [0.1.21](docs/verification/0.1.23.md)                     | Sign in on the web with an existing provider.                                         | Check callback origin, recovery and verified email collision behavior.                                                                    |
| [0.1.22](docs/api.md#login-and-handoff)                   | Use the system browser from the desktop.                                              | Cancel, retry and verify the PKCE handoff and Keychain session.                                                                           |
| [0.1.23](docs/verification/0.1.23.md)                     | Link another sign-in method to the same workspace.                                    | Prove identity continuity and protect the last usable method during concurrent removals.                                                  |

Each target includes its own [release checks](#closing-a-patch). Pull a fix forward when it blocks an applicable journey. A later feature target cannot waive a current regression. The phase numbers in the engineering guides remain historical references.

## Research

- [x] Resolve capabilities for the saved provider and selected model. Show unsupported tools before sending. Verify the actual request emitted through the [provider bridge](apps/desktop/provider_bridge.go).
- [x] Connect a search service and a bounded public-page reader to the [Go runtime](apps/desktop/main.go). Keep fixtures selectable only for explicit test use. Distinguish offline, blocked, failed and empty results.
- [x] Exercise one-call, whole-turn and per-Bot decisions. Two searches and three reads need one explicit group approval. A follow-up asks again unless an active Bot grant covers it. Denied calls dispatch zero requests.
- [x] Persist call IDs, chronological tool outcomes and validated sources with the answer. Reopen the completed turn without dispatching again. Follow the [research contract](docs/plans/research.md).

## Conversation recovery

- [x] Save interactive plan results per step. Review and resume the latest attempt with a cumulative budget. See [ADR 0010](docs/adr/0010-durable-plan-tasks.md) and [local qualification](docs/verification/task-execution.md).
- [x] Replay affected steps after a same-goal edit, retain historical results and share the original budget. See [ADR 0011](docs/adr/0011-plan-replay.md).
- [x] Complete local [replay qualification](docs/plans/task-execution.md#replay-qualification) for branch lineage, explicit restore and repeated interruption. Preserve uncertain calls and spending across step removal and restoration.
- [x] Add [detached command receipts](docs/adr/0021-command-admission.md) and [independent event readers](docs/adr/0022-event-delivery.md) for the embedded owner and optional daemon.
- [x] Add [Task Center, Run Explorer and Compare](docs/adr/0012-workspace-task-center.md) in the verified workspace. Keep the automation inbox and scheduled permissions separate. Inspect a trace or compare two attempts without dispatching new work.
- [ ] Extend [local P0 verification](docs/verification/task-execution.md#p0-verification) to additional platforms and providers before wider rollout.
- [ ] Review the [P1–P3 proposals](docs/adr/0012-workspace-task-center.md#delivery-order) independently, starting with usage accounting, evaluation baselines and versioned artifact sharing.
- [ ] Decide [independent publication, recurring plans and external effects](docs/plans/task-execution.md#later-phases) before extending retention or retry authority.

- [x] Keep in-memory drafts and pending send IDs separate for identical text in two conversations. Extract the composer and tool timeline views.
- [x] Extract [workspace features](docs/plans/0.1.8.md) from the panel. Check model, Bot, approval, schedule and keyboard interactions.
- [x] Save drafts only in the local Next profile. Restore branch reading position during navigation and reconcile duplicate events and ambiguous acknowledgments. See [0.1.9](docs/plans/0.1.9.md).
- [x] Discover models without generating an answer. Keep measured usage tied to the original run and flag partial totals after replay.
- [ ] Interrupt the native bridge during edit and regeneration. Check reconnection and provider request counts in the packaged WebView.

## Bot context

- [x] Budget text against the selected model window. Exercise a marker beyond byte 1024 and UTF-8 truncation with a smaller model.
- [x] Show the selected Bot, attachment scope, included text and omitted content in the [context preview](docs/plans/0.1.10-0.1.15.md#bot-workspaces).
- [ ] Check memory, search, attachment and grant isolation across two Bots. After removal, verify the next request, derived data and restored history against the [retention policy](docs/storage.md#data-lifecycle).
- [ ] Keep extensions disabled by default. Run a fixture through the same policy and cancellation path before considering third-party execution.

## Scheduled runs

- [x] Load saved providers before the first scheduler tick. Offer separate scheduled grants and revocation. An interactive grant alone must produce a blocked occurrence with a reason.
- [x] Distinguish a duplicate occurrence from a storage error. Preserve the due occurrence on a failed claim, reconcile interrupted runs and avoid replaying an uncertain external effect.
- [x] Cancel a running occurrence from its history without pausing the schedule. Validate ownership and persist the terminal state before closing the database.
- [x] Link explicit retries to eligible failed occurrences. Reject a second retry of the same failure.
- [ ] Verify notification navigation, pause, missed runs, sleep, time zone changes and restart on macOS. Execution stops with the desktop process.
- [x] [Reviewed chat scheduling](docs/adr/0025-scheduling-in-chat.md) · Review one-time reminders and recurring jobs. Verify [local delivery and scheduled permissions](docs/plans/natural-language-schedules.md#acceptance-cases) separately.

## Accounts and sync

- [x] Separate [local credential removal and server revocation](docs/plans/0.1.7.md#sign-out). Block session restoration during pending cleanup.
- [x] Test login sessions, revocation and theme conflicts with two Go clients and a disposable PostgreSQL API.
- [ ] Exercise packaged sign-in, expiry and offline recovery. Preserve local history and ignore stale account responses.
- [x] Extend the deletion rule from `0.1.1` to a per-account offline queue with stable operation IDs. Present both versions on conflict. Apply the confirmed theme only to the opted-in profile.
- [ ] Run the two-profile replay matrix with packaged clients against an isolated API. Verify that conversations, files, provider credentials and tool grants stay local.

## Repeatable acceptance

- [x] Add [Go and Chromium checks](docs/e2e.md) and a [macOS package smoke test](tools/native-smoke.swift).
- [ ] Run the same controlled clock, profile and provider scenarios through both native windows and verify first paint and OS behavior.
- [ ] Exercise the [launcher matrix](docs/e2e/foundation.md#e07-launcher-matrix), [PostgreSQL faults](docs/verification/postgres.md) and [clean candidate build](docs/verification.md#candidate-snapshot). Compare cold start and artifact size against the archived baseline on the same architecture.
- [ ] Record results by build, OS, case and surface. Keep unrun variants and known limits visible in the release decision.

## Closing a patch

1. Set the same `0.1.x` version in [package.json](apps/desktop/package.json) and [mygo.json](apps/desktop/mygo.json) when preparing the candidate. Verify the reported version, generated files, bundle identifier and signature on that build.
2. Run `bun run check`, the affected regression cases and all applicable [acceptance checks](docs/e2e.md#decision). Record each surface independently. A missing required result keeps the candidate open.
3. Archive the implemented scope, revision, evidence, limitations and deferred case IDs under `docs/archive/<version>.md`. Link it here, carry unresolved work forward and mark a release published only with release evidence.

A background daemon, hosted runs, conversation sync, a bundled Pi worker, third-party extension execution, an MCP marketplace and multi-agent orchestration require separate product decisions. Revisit the [architecture](ARCHITECTURE.md#what-would-change-this-design) when a concrete use case justifies them.
