# Verification

## How to use this matrix

For a product change, start with [feature interactions](interactions.md), follow the journey ID into the [E2E standard](e2e.md), then select the relevant cases below. Record independent results per surface using the [result record](e2e.md#result-record).

A case can need more than one test layer. For example, E11 verifies what a person sees after reconnecting. C4 also requires controlled delivery of a duplicate or missing sequence. Keep the lower-level fault test alongside the E2E evidence. The matrix contains 42 cases. R1–R10 cover regressions, the candidate build and acceptance design. D1–D5 review product design. Track automated coverage separately from both these checks and E01–E20.

## Current checks

Run commands from the repository root unless a different directory is specified. The [root scripts](../package.json) and [CI workflow](../.github/workflows/ci.yml) define the actual commands.

| Scope                    | Command or environment                                        | Evidence                                                                                  |
| ------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Documentation and skills | `bun run lint`, `bun run format:check`, `bun run check:agent` | Lint, formatting, tooling types, scope selection and skill metadata                       |
| Desktop                  | `bun run agent:check desktop`                                 | Lint, formatting, desktop types, Go tests, vet and web build                              |
| API                      | `bun run agent:check api`                                     | Lint, formatting, migration history, API types, integration tests and build               |
| Workspace                | `bun run check`                                               | Combined checks and builds. No DMG or live provider required.                             |
| Native packaging         | `bun run build` on macOS                                      | Local application and DMG. Verify the packaged app separately.                            |
| CI                       | Ubuntu and macOS jobs                                         | Includes PostgreSQL 17, generated-file drift, server smoke tests and macOS signing checks |

A successful build cannot demonstrate native interaction. For a desktop release record the OS and architecture, version, signature result, bundle size, launch behavior with the dev server stopped, offline home, theme persistence and native build information. Open the Next artifact directly. Keep it isolated from Canary. See [desktop surfaces](desktop.md#current-shell).

For an API release exercise the built server with a dedicated database. Check startup failure with invalid configuration, health, a signed-out `me()`, sign-in and revocation. See the [existing HTTP tests](../apps/api/src/app.test.ts). Report any skipped environment separately.

## Candidate snapshot

**R7.** A local check uses working files. CI builds the commit. Before evaluating a candidate, compare `git diff --cached` with `git diff` for the [desktop config](../apps/desktop/vite.config.ts) and [shared port guard](../tools/vite-port.ts). Use `git status --short` to identify referenced documents and assets that would be missing. Verify that the intended versions of the acceptance, plan and verification guides under `docs/` (`e2e.md`, `interactions.md`, `e2e/`, `plans/`, `archive/`, `verification/`) and any referenced brand assets belong to the same candidate, and that `preview.host` is pinned to `127.0.0.1`.

For a staged candidate, keep the index unchanged while recording the tree ID and exporting it to a fresh temporary directory. Run the following from the repository root.

```sh
git write-tree
candidate="$(mktemp -d)" && git checkout-index --all --prefix="$candidate/"
```

For a commit, use a clean checkout of that revision. Keep untracked files, local environment files, build outputs and previous task caches out of the copy.

In the exported directory or clean checkout, run `bun install --frozen-lockfile` and `bun run build:web --force` to bypass previous Turbo results. Confirm a nonempty `apps/desktop/dist/client/index.html`, resolvable assets and no drift in the generated route tree. Run the [macOS packaging checks](../.github/workflows/ci.yml) on the same sources. Record the tree ID alongside the results. Repeat if the candidate changes.

## Database selection

**R4 and R2.** The [test helper](../packages/db/src/testing.ts) validates the URL and connected database name. [Turbo](../turbo.json) forwards `TEST_DATABASE_URL` to the uncached API test task. With no override, [the API suite](../apps/api/src/app.test.ts) uses PGlite. For actual PostgreSQL coverage use `bun run test:api` with `TEST_DATABASE_URL` targeting a disposable, migrated `kipivo_test` database. Use a separate `DATABASE_URL` for migrations only after verifying the target. The [PostgreSQL CI job](../.github/workflows/ci.yml) already runs the direct command.

Use the [PostgreSQL procedures](verification/postgres.md) to check the actual target before any write, compare the command paths and inject registration, renewal or pool faults. The in-memory suite cannot prove PostgreSQL connection behavior.

## Planned acceptance tests

These cases define delivery criteria for the [roadmap](../ROADMAP.md). Choose a [delivery plan](README.md#delivery-plans) to see the dependencies. A case describes an expectation. Only recorded results establish coverage.

### Phase 0.1 — Regression checks

| ID  | Exercise                                                                                                                                                                                                                                             | Pass condition                                                                                                                                                                                                                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | [Age a test session](verification/postgres.md#r1-session-renewal) into its refresh window. Compare `me()` with direct `get-session` using equivalent starting expiry. Test fresh, revoked and concurrent sessions.                                   | The database and client cookie renew together. Fresh calls avoid redundant rotation. A revoked session returns 401. No cookie crosses requests.                                                                                      |
| R2  | Apply the [selector matrix](verification/postgres.md#r4-target-validation) across all three [test commands](verification/postgres.md#r2-test-command-parity).                                                                                        | The same selection produces the same backend or validation failure, with no cached success or URL in logs.                                                                                                                           |
| R3  | Delay hydration and check the [first-paint matrix](design-system.md#first-paint-acceptance) in E04.                                                                                                                                                  | Saved choice, first document frame and settled palette agree. Pre-document native window background is recorded separately and checked against the saved native setting. System fallback tracks OS changes without hydration errors. |
| R4  | Exercise [target validation](verification/postgres.md#r4-target-validation) for the direct and Turbo test paths.                                                                                                                                     | Rejected URLs never connect. An identity mismatch closes the client with zero writes. A verified target accepts the fixture.                                                                                                         |
| R5  | Fail [credential creation](verification/postgres.md#r5-registration-rollback) after user insertion on a disposable database. Retry, then race two registrations for a fresh email.                                                                   | Failure leaves zero matching users, credentials and sessions. Retry works. Concurrent attempts commit one identity with one credential.                                                                                              |
| R6  | Run the [E07 native variants](e2e/foundation.md#e07-launcher-matrix), including a responding foreign service.                                                                                                                                        | No foreign content or second window. The owning process survives. Closing Next releases only its own listener.                                                                                                                       |
| R7  | Build the [candidate snapshot](#candidate-snapshot). Check public preview with port zero and IPv4 loopback binding separately.                                                                                                                       | The exact candidate prerenders and packages. Public preview binds `127.0.0.1` and refuses port zero.                                                                                                                                 |
| R8  | In a [test pool of one](verification/postgres.md#r8-database-deadlines), reserve the connection and queue another request with a shorter queue limit. Release it. Separately hold a database lock from another client and issue a conflicting query. | Queue and query/cancel limits fire in their respective tests within the recorded budget and tolerance. Release the lock and verify another query succeeds.                                                                           |
| R9  | Build without credentials. Run API preview with only root settings, then test a shell override and a missing required key.                                                                                                                           | Normal preview binds `127.0.0.1:3001` with `cors: false` and serves E05. A conflicting shell port wins over the file and fails. Missing settings fail without disclosing values.                                                     |
| R10 | Review the four [negative controls](e2e.md#acceptance-design-check) against the written steps.                                                                                                                                                       | Each faulty outcome violates an explicit assertion. Track execution separately when each feature exists.                                                                                                                             |

Record browser, native and packaged results separately. The [review baseline](review-2026-12-14.md) documents prior failures and temporary experiments.

### Phase 0.2 — Design checks

| ID  | Exercise                                                                                                                  | Pass condition                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| D1  | Trace three answers, a follow-up to the second, an edit and a restart using the [message tree](conversations.md).         | Every request has one unambiguous ancestor path. No alternate answer enters context.                            |
| D2  | Compare a basic text model to a streaming model with tools using the [provider matrix](providers.md).                     | Each unsupported feature has one predictable UI and adapter outcome.                                            |
| D3  | Recompute both [token budgets](context.md#worked-example) and add a tool exchange larger than the remaining capacity.     | Required content survives intact or fails before dispatch. No orphaned tool messages.                           |
| D4  | Match one Bot, conversation and capability under both [triggers](permissions.md#grant-identity) at every scope.           | Each mismatched trigger fails. A scheduled task cannot inherit an interactive grant.                            |
| D5  | Map an interrupted external operation and a cancelled stream to [errors](errors.md) and [measurements](observability.md). | The user sees the recovery choice, uncertain effects stay visible and diagnostics contain no sensitive content. |

### Phase 1 — Local conversation

| ID  | Exercise                                                                                                                                                        | Pass condition                                                                                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Install with an empty temporary profile. Save a message, quit and relaunch offline.                                                                             | The same conversation opens without login, API traffic or another generation.                                                                        |
| C2  | Interrupt a schema upgrade and attempt to open an unsupported newer schema.                                                                                     | The original data is recoverable. The app reports the problem without resetting the store.                                                           |
| C3  | Lose a send acknowledgement, retry with the same request ID, then reuse it with different input.                                                                | One user message, one run, one provider invocation. The changed request conflicts.                                                                   |
| C4  | Switch views and reload between two committed chunks. Inject duplicates and a missing sequence.                                                                 | The view catches up exactly once in order. A stale cursor reloads the snapshot. The provider is invoked once.                                        |
| C5  | Cancel during streaming and race the final chunk against stop.                                                                                                  | A single terminal outcome wins. Partial text is retained. No later update resurrects the run.                                                        |
| C6  | Stop the process after a checkpoint. Reopen, then regenerate with a different model.                                                                            | The old run is interrupted. The user sees its partial text and a distinct new answer linked to the original question.                                |
| C7  | Exercise invalid credentials, timeout, disconnect, credential removal and a successful provider stream.                                                         | Actionable errors and explicit retry. No secrets in logs, events or snapshots. Earlier answers remain readable.                                      |
| C8  | [Edit and send](e2e/local-chat.md#e12-edit-and-send) a follow-up from B. Cancel a separate edit, reopen both paths and submit a fresh intent from a stale view. | The edit creates one sibling with the same parent. The original survives. Context follows the edited path. Cancel and stale submit create zero runs. |
| C9  | Switch model windows and try unsupported images or tools. Exceed the required budget.                                                                           | Context is recalculated, saved history is intact and incompatible requests cause zero provider traffic.                                              |
| C10 | Interleave provider fragments, repeat cumulative usage and reconnect during a run with a fake clock.                                                            | Text, timing and usage are counted once. Missing usage remains unknown. Redaction markers stay out of logs.                                          |
| C11 | Open the profile twice, create a conversation without a Bot ID, then try an invalid parent from another conversation.                                           | The default Bot ID remains stable. The invalid parent is rejected without creating a run.                                                            |

### Phase 2 — Tools

| ID  | Exercise                                                                                                                                                                                      | Pass condition                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| T1  | Approve the named web group for one run. Request two searches and three page reads. Send a follow-up.                                                                                         | One decision in the first run. The follow-up asks again by default.                                                          |
| T2  | [Allow one call](e2e/research.md#e14-single-call-consent), repeat with a new call ID and the same arguments, then reject. Also expire or cancel a pending request and submit a late decision. | The first call runs exactly once. The second asks again. Denied, stale, expired and stopped calls add zero dispatches.       |
| T3  | Finish parallel tools in reverse order and return a page with many asset links.                                                                                                               | Rows stay in request order. Citations point to relevant sources and raw assets stay collapsed.                               |
| T4  | Use fixture destinations for a redirect outside policy, oversized output and an instruction embedded in a page.                                                                               | Disallowed destinations receive no traffic. Output is bounded. Page content never grants a capability.                       |
| T5  | Interrupt between tool dispatch and its recorded outcome. Repeat a proposal beyond the step limit.                                                                                            | The unknown outcome stays visible without automatic replay. The loop stops within budget.                                    |
| T6  | [Revoke search](e2e/research.md#e15-revoking-a-bot-grant) mid-run and request it again. Check a scheduled trigger against the interactive grant with otherwise identical IDs.                 | Revoked search prompts before dispatch. Page reads remain independent. A scheduled request cannot use the interactive grant. |
| T7  | Split arguments across frames, issue two overlapping proposals, then deny one and exceed the context budget with a long result.                                                               | Only complete, approved calls execute. Results retain their call IDs. Truncation is explicit and the denial remains paired.  |

### Phases 3 through 5

| ID  | Exercise                                                                                        | Pass condition                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| B1  | Switch Bots and edit model defaults during a run.                                               | Grants and context remain isolated. The run retains its initial configuration.                                    |
| B2  | Add an attachment and a memory, inspect them, then remove their last references.                | Search no longer returns them. Managed copies are removed and original files remain intact.                       |
| B3  | Enable only search for one Bot and revoke it mid-run. Test a fixture extension.                 | Reads still prompt. Future search calls respect revocation. Extensions use the same policy gate.                  |
| S1  | Simulate sleep, wake, a daylight-saving change and restart at an occurrence boundary.           | At most one run per occurrence. Skips follow the documented missed-run policy.                                    |
| S2  | Schedule an operation approved only for chat.                                                   | The task blocks with a visible reason. It cannot borrow an interactive grant.                                     |
| S3  | Cancel a scheduled run, then quit fully and reopen.                                             | History and notifications agree. The app makes no claim that work continued after process exit.                   |
| A1  | Test packaged sign-in, expiry, sign-out and device revocation.                                  | Revoked access fails. Local history remains readable offline.                                                     |
| A2  | Edit a shared preference offline on two devices, delete it on one, then reconnect out of order. | The documented conflict policy applies consistently. Duplicate deliveries cannot silently resurrect deleted data. |
| A3  | Switch accounts with pending writes and sync disabled for the new account.                      | Pending data stays with the original account. No credentials, history or permissions cross accounts.              |

## Test design

Use a scripted provider, fake clock, fixture network transports, temporary Next profile and fake credential store. Count provider and tool invocations independently of UI events. Force disconnects at transaction boundaries. Repeat concurrency cases with Go's race detector on a supported host. Reserve provider-specific live checks for an explicitly configured test account.

Record scenario ID, build, platform, outcome and a short redacted failure description. Keep credentials, cookies, real prompts, file contents and full provider payloads out of artifacts.
