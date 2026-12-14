# Kipivo Next roadmap

**Next work** — Stabilize the candidate tree and close **Track 0.1a** (desktop launcher, preview loopback binding, candidate build, and first-paint theme) so Phase 1 can start without waiting on the server. **Track 0.1b** (test database isolation, registration rollback, session renewal, database deadlines, and API preview) runs in parallel and gates API releases rather than offline desktop chat. The first product milestone remains a local conversation that reopens with the API stopped.

This plan tracks the `next` worktree. An unchecked item describes proposed work. Phases express dependencies and priorities, with no release dates implied.

| Phase | Outcome                                                                                                    | Status               | Evidence required                                                          |
| ----- | ---------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------- |
| 0     | Offline shell and independent account API                                                                  | Implemented baseline | [Current checks](docs/verification.md#current-checks)                      |
| 0.1a  | Desktop and build gate ([R6, R7, R3, R10](docs/plans/foundation.md#track-01a--desktop-and-build))          | Next (gates Phase 1) | [R3, R6, R7, R10](docs/verification.md#phase-01--regression-checks)        |
| 0.1b  | API and PostgreSQL track ([R4→R2, R5, R1, R8, R9](docs/plans/foundation.md#track-01b--api-and-postgresql)) | Parallel (gates API) | [R1, R2, R4, R5, R8, R9](docs/verification.md#phase-01--regression-checks) |
| 0.2   | Review the chat contracts before schema implementation                                                     | Drafted              | [D1–D5](docs/plans/contracts.md)                                           |
| 1     | A conversation survives restart (depends on 0.1a and 0.2; independent of 0.1b)                             | Planned              | [C1–C11](docs/plans/local-chat.md)                                         |
| 2     | The assistant can research with scoped consent                                                             | Planned              | [T1–T7](docs/plans/research.md)                                            |
| 3     | Bots have distinct context and capabilities                                                                | Planned              | B1–B3                                                                      |
| 4     | Scheduled runs follow explicit policies                                                                    | Planned              | S1–S3                                                                      |
| 5     | Accounts and optional replication across devices (requires 0.1b)                                           | Exploratory          | A1–A3                                                                      |

Scenario IDs refer to the [acceptance tests](docs/verification.md#planned-acceptance-tests). Each change should deliver observable behavior, cover the failure path, and leave the desktop usable offline. Close a phase when its scenarios pass on the applicable surfaces.

## End-to-end coverage

Use the [interaction catalog](docs/interactions.md) to locate each control and the [E2E standard](docs/e2e.md) to select surfaces and record outcomes. These IDs supplement the verification cases above. Require only the parts delivered by the phase under review. Record deferred variants explicitly and rerun the complete journey when its dependencies ship.

| Phase      | Journeys                     | Acceptance focus                                                                                          |
| ---------- | ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| 0 and 0.1a | E01–E04, E07 (desktop/build) | Shell, native startup, offline package, theme first paint, desktop preview binding and candidate snapshot |
| 0 and 0.1b | E05–E06, E07 (API)           | HTTP identity, registration rollback, session renewal, database deadlines, API preview and test isolation |
| 0.2        | Design review                | D1–D5 are design checks. Future journeys remain unrun.                                                    |
| 1          | E08–E12                      | Local history, provider setup, composition, interruption, branch isolation and answer actions             |
| 2          | E13–E16                      | Scoped approval, denial, expiry, default Bot settings and chronological tool results                      |
| 3          | E15, E17                     | Repeat grant isolation across named Bots. Exercise attachments, memory deletion and extension policy.     |
| 4          | E18                          | Scheduled permissions, missed occurrences, cancellation and history                                       |
| 5          | E19–E20                      | Packaged sign-in, revocation and two-device sync isolation                                                |

## Phase 0 — Foundation

- [x] Package a MyGo window with a prerendered React home page, native build details, a browser fallback, and theme selection.
- [x] Serve Better Auth and authenticated `me()` requests through Hono and oRPC on Bun.
- [x] Provide PostgreSQL migrations, in-memory tests, CI jobs, formatting, linting, and commit hooks.

See the [current architecture](ARCHITECTURE.md#what-runs-today). The API login flow has only been integrated on the server side.

## Phase 0.1 — Foundation fixes

The [foundation plan](docs/plans/foundation.md) splits the five P1 and five P2 findings into two independent tracks so server hardening does not block the offline desktop milestone. [R1–R3](docs/review-2026-12-14.md#reproduced-issues) were reproduced in an isolated copy. [R4–R10](docs/review-2026-12-14.md#worktree-review) came from static review. Runtime fixes remain open.

### Track 0.1a — Desktop and build gate (prerequisite for Phase 1)

- [ ] **R7 & R6** — Assemble and verify the exact candidate tree, pin `preview.host` to `127.0.0.1` alongside `server.host`, and confirm native listener ownership in the desktop launcher.
- [ ] **R3** — Apply the saved theme before first document paint (recording the pre-document native window background separately until Go-owned settings land in Phase 1).
- [ ] **R10** — Review the [four acceptance counterexamples](docs/e2e.md#acceptance-design-check) against written assertions. Record future feature journeys separately.

### Track 0.1b — API and PostgreSQL track (parallel; prerequisite for API releases and Phase 5)

- [ ] **R4 → R2** — Verify the PostgreSQL test target before enabling `api#test` Turbo passthrough.
- [ ] **R5, R1 & R8** — Test atomic registration rollback, per-request RPC renewal cookie forwarding, and bounded pool/query/cancel waits on the verified fixture.
- [ ] **R9** — Load root settings for API preview, pin `preview.host` to `127.0.0.1` with `preview.cors: false`, and reject conflicting overrides.

## Phase 0.2 — Review the contracts

Use the [contract walkthrough](docs/plans/contracts.md) to trace one conversation through the five decisions. Add executable tests as each feature ships, starting with local conversations in phase 1.

- [ ] **D1** — Agree on [message branches](docs/conversations.md), selection after restart and regeneration from an earlier question.
- [ ] **D2** — Define a minimal [provider contract](docs/providers.md) and decide how unsupported features are surfaced.
- [ ] **D3** — Walk through [context selection](docs/context.md), counting and overflow for two model windows.
- [ ] **D4** — Confirm the [default Bot and grant boundaries](docs/permissions.md#grant-identity) for every trigger and scope against the [security model](docs/security.md).
- [ ] **D5** — Map [failure codes](docs/errors.md) to retry behavior and [redacted diagnostics](docs/observability.md).

## Phase 1 — Persistent local chat

The [local chat plan](docs/plans/local-chat.md) breaks the first milestone into five independently verifiable changes. No SQLite driver or model provider has been selected.

- [ ] **1.1–1.2** Open a Next-only profile, establish the default Bot and restore a fixture conversation offline.
- [ ] **1.3–1.4** Accept a send once, stream through reload and cancellation, then qualify a real provider.
- [ ] **1.5** Retain sibling answers, edit an earlier question and reopen the chosen path without a request.

**Exit** — [E08–E12](docs/e2e/local-chat.md) pass in the packaged app. Reading history works with the account service and provider stopped.

## Phase 2 — Research and approvals

The [research plan](docs/plans/research.md) adds tools to the existing run manager. Start with a controlled adapter and one default Bot.

- [ ] **2.1–2.2** Validate proposals, enforce scoped decisions, persist separate search and page-read grants and handle revocation.
- [ ] **2.3–2.4** Bound web access, retain sources and render calls in request order with inline approvals.

**Exit** — [E13–E16](docs/e2e/research.md) distinguish one call from a whole turn, preserve a denial across reload, and stop further automatic dispatch after revocation. Repeat the named Bot variant in phase 3.

## Phase 3 — Personal workspaces

- [ ] Extend the default Bot into a multi-Bot editor with versioned instructions, model defaults and per-tool settings. Isolate Bot-level grants and context.
- [ ] Add managed attachments, local text search, and explicit controls for adding, inspecting, and deleting remembered information.
- [ ] Evaluate MCP tools, skill loading, and a Pi adapter separately. Use a fixture extension to test the same permission and cancellation path before enabling third-party execution.

**Exit** — Changing Bots leaves prior history intact. A new Bot cannot inherit another Bot's files, grants, or model context. Optional integrations need a measured benefit and can be left disabled.

## Phase 4 — Automation

- [ ] Start with schedules while the desktop process is running. Store the time zone, next occurrence, missed-run policy, and unique occurrence ID.
- [ ] Use the same run manager with a separate scheduled policy. A missing decision blocks the task and produces a visible reason.
- [ ] Add run history, notifications, cancellation, and deduplication across sleep, wake, and restart.

**Exit** — Each due occurrence creates at most one run. A user can tell whether it ran, was skipped, or needs attention. Only evaluate a daemon when execution after full quit is a product requirement.

## Phase 5 — Optional account services

- [ ] Validate packaged desktop sign-in, logout, expiry, and device revocation against the [account boundary](docs/api.md#desktop-sign-in-proposal).
- [ ] Specify the synchronized record types, consent, conflict behavior, encryption, retention, and deletion. Trial one non-sensitive preference before conversation history.
- [ ] Test offline edits on two devices, simultaneous changes, deletion, interrupted sync, and account switching.

**Exit** — A user can inspect what leaves the device, revoke a device, and keep using local history offline. Hosted runs, paid model access, billing, and collaboration each need a separate product decision before implementation.

If unattended cloud execution or team collaboration becomes the first customer requirement, revisit [ADR 0001](docs/adr/0001-local-first.md) and this ordering before building a second execution service.
