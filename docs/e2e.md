# End-to-end acceptance

Use this guide to decide whether a user can complete a task on a particular build. The [interaction catalog](interactions.md) defines the controls and expected feedback. The [verification matrix](verification.md#planned-acceptance-tests) supplies edge cases and lower-level checks. The [roadmap](../ROADMAP.md) determines which features are in scope.

**Status** — E01–E20 are acceptance requirements. The [0.1.0 archive](archive/0.1.0.md) separates implemented behavior from observed gaps. The [patch sequence](../ROADMAP.md#patch-sequence) assigns follow-up journeys. Run `bun run playwright install chromium` once and `bun run test:e2e` with port 5173 free. This runs the Go suite and [browser interactions](../e2e/desktop.spec.ts). The native bridge in Chromium is simulated. Follow the [verification record](verification/0.1.x.md) for real transports, package smoke and outstanding variants.

## Acceptance rules

1. Name the build, feature scope, required surfaces and case IDs before testing. Use a new profile unless testing persistence. For upgrades, restart or revocation, keep the same fixture identity until the last assertion.
2. Start at the visible control, launch command or public HTTP endpoint. Use the real app path through the component under test. For chat, keep the React view, MyGo bridge, Go manager and local store connected. Replace external providers and tools with controlled fixtures only at their boundaries.
3. Observe the visible outcome **and** an independent effect such as a surviving record, rejected HTTP request or fixture invocation count. For a forbidden action, check the counter through terminal state and reopen. A hidden prompt alone proves nothing about dispatch.
4. Exercise the success path and the listed failure or recovery path. Wait for meaningful states with a recorded deadline. A timeout fails the case. Repeating a failed case records another attempt and preserves the first failure.
5. Save a [result record](#result-record) per case and surface. Restore test settings and close only test-owned processes. Keep credentials, cookies, private paths, chats, file content and full request bodies out of reports and recordings.

### Decision

| Result  | Meaning                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------- |
| Pass    | All assertions for that case and surface hold, with evidence.                                     |
| Fail    | A required assertion failed, the deadline expired or the result was inconsistent across repeats.  |
| Blocked | A prerequisite or safe test fixture is missing. Record the blocker and the exact unverified step. |
| Not run | No attempt on this build. Planned features outside the release stay out of the denominator.       |

For a change, run the affected journeys plus the smoke checks for its delivery surface. For a release candidate, require **all applicable journeys to pass** on each supported release target. Count results by case and surface. Report failed, blocked and unrun required cases separately. An applicable missing result prevents sign-off. Keep an open regression visible even when another part of the journey passed.

Stop release approval on data loss, cross-user or cross-Bot disclosure, unauthorized dispatch, duplicate external effects, a blank packaged window or inability to reopen history. Record the smallest reproducer, preserve redacted evidence and rerun the affected journey and adjacent recovery case after the fix.

## Environments and fixtures

| Surface                | Setup from the repository root                                                                                                                                                                   | What it proves                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| W · Browser            | `bun run dev:web` at `http://127.0.0.1:5173/` with a clean browser context                                                                                                                       | Preview fallback, layout, keyboard and browser persistence                   |
| N · Native development | Stop W, run `bun run dev`, open the Next window                                                                                                                                                  | Generated bindings, native callbacks and window behavior                     |
| P · Packaged desktop   | `bun run build`, stop Vite and the API, launch the Next artifact under `apps/desktop/build/` with an isolated OS test account                                                                    | Embedded assets, real bridge, offline startup and process recovery           |
| H · HTTP               | Use [API setup](../README.md#database-and-authentication) with a disposable migrated `kipivo_test` database. Run `bun run dev:api`, then separately `bun run build:api` and `bun run start:api`. | Actual requests on `127.0.0.1:3001`, response headers and persisted identity |
| L · Launcher           | Follow the [E07 matrix](e2e/foundation.md#e07-launcher-matrix). Start each variant with known port ownership.                                                                                    | Listener identity, conflict reporting, exit behavior and cleanup             |

Record both H variants when routing, authentication or startup changes. W and N share a port. Run them sequentially except during the explicit E07 contention test. P must open at `mygo://localhost/` with no dev server. Isolate network access for the test process or VM. Leave the user's connection, existing profiles, clipboard and installed applications untouched. Use the [Next identifier](../apps/desktop/mygo.json) to distinguish the artifact from Canary.

For chat tests, configure a deterministic text model that emits three distinct chunks and pauses after the first committed chunk. Add a second model with a smaller context and no tools. Have the fixture count calls by opaque ID and let the test release, fail or delay each response. For research, script two searches and three public page reads with stable source IDs. Substitute a controlled transport behind policy checks. Use a fake clock for expiry and scheduling. Record which fixtures were used.

## Foundation journeys

Use the [foundation procedures](e2e/foundation.md) with the [regression matrix](verification.md#phase-01--regression-checks). The last column identifies related checks. A journey and a regression test can have different results.

| Journey                                                                    | Surface | Related checks  |
| -------------------------------------------------------------------------- | ------- | --------------- |
| [E01 Browser home](e2e/foundation.md#e01-browser-home)                     | W       | Shell layout    |
| [E02 Native window](e2e/foundation.md#e02-native-window)                   | N       | Native bridge   |
| [E03 Offline package](e2e/foundation.md#e03-offline-package)               | P       | R7              |
| [E04 Appearance](e2e/foundation.md#e04-appearance)                         | W, N, P | R3              |
| [E05 HTTP routing](e2e/foundation.md#e05-http-routing)                     | H       | R8, R9          |
| [E06 Sign-in and revocation](e2e/foundation.md#e06-sign-in-and-revocation) | H       | R1, R5          |
| [E07 Launcher matrix](e2e/foundation.md#e07-launcher-matrix)               | L       | R6, R7, R9, R10 |

Desktop release smoke covers E03 and the P variant of E04. API release smoke covers the built H variant of E05 and E06. Include E07 when listener configuration changes. Record the [R1–R10 checks](verification.md#phase-01--regression-checks) separately. For example, a successful E06 does not exercise registration rollback or concurrent renewal. Design checks and builds cannot count as completed product journeys.

## Product journeys

Start a journey when the feature enters scope. Use N during development and repeat on P for desktop acceptance. Record fault injection separately when it requires an instrumented build. For account cases, run the offline launch first, then connect only to the designated test service.

| Journey                                                                  | Surface            | [Verification cases](verification.md#planned-acceptance-tests) |
| ------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------- |
| [E08 Local history](e2e/local-chat.md#e08-local-history)                 | N, P               | C1, C2, C11                                                    |
| [E09 Model setup](e2e/local-chat.md#e09-model-setup)                     | N, P               | C7, C9                                                         |
| [E10 Send once](e2e/local-chat.md#e10-send-once)                         | N, P               | C3                                                             |
| [E11 Stream and recover](e2e/local-chat.md#e11-stream-and-recover)       | N, P               | C4, C5, C6, C10                                                |
| [E12 Edit and send](e2e/local-chat.md#e12-edit-and-send)                 | N, P               | C6, C8                                                         |
| [E13 One research turn](e2e/research.md#e13-one-research-turn)           | N, P               | T1                                                             |
| [E14 Single-call consent](e2e/research.md#e14-single-call-consent)       | N, P               | T2, T7                                                         |
| [E15 Revoking a Bot grant](e2e/research.md#e15-revoking-a-bot-grant)     | N, P               | T6, B1, B3                                                     |
| [E16 Tool order and sources](e2e/research.md#e16-tool-order-and-sources) | N, P               | T3, T4, T5, T7                                                 |
| [E17 Personal data](e2e/later.md#e17-personal-data)                      | N, P               | B2, B3                                                         |
| [E18 Scheduled runs](e2e/later.md#e18-scheduled-runs)                    | N, P               | S1, S2, S3                                                     |
| [E19 Account access](e2e/later.md#e19-account-access)                    | P + H              | A1                                                             |
| [E20 Sync isolation](e2e/later.md#e20-sync-isolation)                    | Two P profiles + H | A2, A3                                                         |

## Acceptance design check

For R10, walk each hypothetical failure below through the written assertions. A reviewer should be able to point to the step that fails. A design review has no E2E pass result.

| Journey                                         | Fault to detect                                                | Decisive observation                                                    |
| ----------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [E07](e2e/foundation.md#e07-launcher-matrix)    | An override is ignored or startup fails for a different reason | With both ports free, only a rejection naming the override passes       |
| [E12](e2e/local-chat.md#e12-edit-and-send)      | Editing overwrites F or submits no new request                 | F and F2 both exist under B and exactly one new request used F2         |
| [E14](e2e/research.md#e14-single-call-consent)  | A single decision accidentally authorizes the whole turn       | S2 must wait at zero dispatches despite having the same arguments as S1 |
| [E15](e2e/research.md#e15-revoking-a-bot-grant) | A run reuses the grant captured at startup                     | After revocation is saved, S2 must prompt and remain at zero dispatches |

## Result record

Use one row per attempt, surface and variant. Record the related regression ID when applicable. A journey passes only when every required variant passes. Use an artifact hash or a build ID when testing uncommitted changes.

| Build and OS               | Case and surface                   | Fixture and starting state     | Expected and observed                   | Independent evidence                             | Result                         | Follow-up                     |
| -------------------------- | ---------------------------------- | ------------------------------ | --------------------------------------- | ------------------------------------------------ | ------------------------------ | ----------------------------- |
| Build ID, OS, architecture | Case ID, surface, variant, attempt | Profile, model, network, clock | Last successful step and any difference | Redacted capture, status, count or reopen result | Pass, Fail, Blocked or Not run | Issue, owner and retest build |

Summarize the planned scope, passed count, unresolved case IDs and release decision. Never turn the plan itself into a passing report.
