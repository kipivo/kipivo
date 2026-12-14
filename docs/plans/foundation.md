# Phase 0.1 · Foundation fixes

[Roadmap](../../ROADMAP.md#phase-01--foundation-fixes) · [Regression matrix](../verification.md#phase-01--regression-checks) · [E01–E07](../e2e/foundation.md)

**Goal.** A developer can start the intended app, run tests against the intended database and reproduce the candidate build from Git. Users can register, stay signed in and reopen the desktop with their chosen appearance. All runtime fixes below still need evidence.

To avoid blocking offline desktop chat on server hardening, Phase 0.1 is split into two independent tracks:

- **Track 0.1a (Desktop and build)** gates [Phase 1](local-chat.md) packaged work and needs no PostgreSQL server.
- **Track 0.1b (API and PostgreSQL)** runs in parallel and gates API releases and [Phase 5](../../ROADMAP.md#phase-5--optional-account-services).

## Findings and priorities

The [first review](../review-2026-12-14.md#reproduced-issues) reproduced R1–R3. The [follow-up](../review-2026-12-14.md#worktree-review) identified seven more risks by inspection. Current severity reflects the follow-up. R2 moved from P1 to P2 because the direct PostgreSQL test path still works. R4 covers the separate risk of writing to the wrong database.

| ID  | Track | Severity | Work                                                                                       | Evidence to close                                                                 |
| --- | ----- | -------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| R6  | 0.1a  | P1       | [Start MyGo only after Vite binds](../desktop.md#development-launcher)                     | An unrelated HTTP listener on 5173 never opens in the native window               |
| R7  | 0.1a  | P1       | [Verify the staged build](../verification.md#candidate-snapshot) and loopback preview      | The candidate prerenders and packages with `preview.host` and port checks intact  |
| R3  | 0.1a  | P2       | [Apply the saved theme before paint](../design-system.md#first-paint)                      | First document frame and settled state match the saved appearance                 |
| R10 | 0.1a  | P2       | [Strengthen the acceptance cases](../e2e.md#acceptance-design-check)                       | E07, E12, E14 and E15 each distinguish a faulty implementation from a correct one |
| R4  | 0.1b  | P1       | [Verify the test database](../verification/postgres.md#r4-target-validation) before writes | Invalid selectors and a mismatched connection produce zero writes                 |
| R5  | 0.1b  | P1       | [Make email registration atomic](../api.md#registration-transaction)                       | A failed credential insert rolls back and the same email can register             |
| R1  | 0.1b  | P1       | [Forward RPC renewal cookies](../api.md#rpc-session-renewal)                               | Database and client expiries advance together, sessions stay isolated             |
| R2  | 0.1b  | P2       | [Pass the test selector to Turbo](../verification/postgres.md#r2-test-command-parity)      | Direct and workspace tests use the same selected backend                          |
| R8  | 0.1b  | P2       | [Bound database waits](../api.md#database-timeouts)                                        | Queue, query and cancel timeouts fail predictably and the pool recovers           |
| R9  | 0.1b  | P2       | [Align API preview settings](../api.md#api-preview)                                        | Preview binds `127.0.0.1`, loads root settings and rejects conflicting overrides  |

## Work that can proceed together

```mermaid
flowchart LR
  subgraph T01a["Track 0.1a · Desktop and build (gates Phase 1)"]
    R6["R6 Native startup"] --> E07d["E07 Desktop & build"]
    R7["R7 Candidate build"] --> E07d
    R7 --> E04["E04 Appearance"]
    R3["R3 Theme bootstrap"] --> E04
    R10["R10 Design check"]
  end
  subgraph T01b["Track 0.1b · API and PostgreSQL (parallel)"]
    R4["R4 Verify target"] --> R2["R2 Test entry points"]
    R4 --> R5["R5 Registration rollback"]
    R4 --> R1["R1 Session renewal"]
    R4 --> R8["R8 Database deadlines"]
    R9["R9 API preview"] --> E07a["E07 API"]
  end
  T01a --> P1["Phase 1 · Local chat"]
  T01b --> API["API release & Phase 5"]
```

Arrows show which inputs a check needs. R7 supplies the candidate for the packaged and build variants of E04 and E07. Track 0.1a and Track 0.1b have no runtime dependency on each other. Inside Track 0.1b, a developer can implement registration while the test guard is under review using an in-memory fixture until the disposable PostgreSQL target is verified.

### Track 0.1a — Desktop and build

| Change | Owner and smallest useful change                                                                                                                                                                                      | Evidence to collect                                                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R6     | The desktop development launcher owns the Vite listener and MyGo lifetime. Preserve browser-only development.                                                                                                         | An occupied port produces no window. A healthy native launch returns build details. Closing releases 5173.                                                                                 |
| R7     | Assemble a clean commit/staged snapshot, pin `preview.host` to `127.0.0.1` alongside `server.host`, and build the exact candidate with fresh outputs.                                                                 | [Source tree identity](../verification.md#candidate-snapshot), prerendered HTML, loopback preview check, packaged app and [two offline launches](../e2e/foundation.md#e03-offline-package) |
| R3     | The desktop head bootstrap sets the document theme before first paint. Shared UI displays the selected value. Pre-document native window background stays tracked separately until Go-owned settings land in Phase 1. | First and settled document frames on each [E04 surface](../e2e/foundation.md#e04-appearance), with the native window background recorded separately                                        |
| R10    | Review the [four acceptance counterexamples](../e2e.md#acceptance-design-check) against written assertions before implementing the corresponding phases.                                                              | Written walkthrough identifying the failing assertion for each counterexample                                                                                                              |

### Track 0.1b — API and PostgreSQL

| Change  | Owner and smallest useful change                                                                                                                                                          | Evidence to collect                                                                                                                            |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| R4 → R2 | `packages/db` owns test target selection. `apps/api` verifies the opened test client before constructing handlers. Then scope Turbo passthrough to `api#test`.                            | [Backend selection](../verification/postgres.md#r2-test-command-parity) for all three commands, including rejected targets                     |
| R5      | Change the adapter in `packages/auth` without changing the schema. Use the real registration handler for failure injection.                                                               | [Rollback and retry](../verification/postgres.md#r5-registration-rollback) plus a clean [E06](../e2e/foundation.md#e06-sign-in-and-revocation) |
| R1      | Let the API propagate authentication headers per request. Preserve the public RPC payload and direct auth routes.                                                                         | [Independent cookie jars](../verification/postgres.md#r1-session-renewal) and a revoked-session replay                                         |
| R8      | Keep request limits (`queue_timeout`, `query_timeout`, and bounded `cancel_timeout` or server `statement_timeout`) in the API client configuration. Leave migration behavior independent. | [Separate wait and execution failures](../verification/postgres.md#r8-database-deadlines) with successful reuse of the pool                    |
| R9      | The API Vite config resolves the root environment for both serve modes and sets `preview: { host: "127.0.0.1", cors: false }`. Keep builds independent of secrets.                        | Successful preview on `127.0.0.1:3001`, rejected shell override and missing-key failure from [E07](../e2e/foundation.md#e07-launcher-matrix)   |

## Closing a finding

Attach a redacted record to the change that fixes it. Include the finding ID, tree or commit, surface, failing observation, corrected observation and remaining gaps. Update the [roadmap](../../ROADMAP.md) with links to those records. Keep historical measurements in the dated review.

R10 concerns the [four acceptance counterexamples](../e2e.md#acceptance-design-check). Review their written assertions now. Execute E07 on current launchers, E12 on local chat, E14 and the default Bot part of E15 on research, then repeat E15 across named Bots. A design check cannot establish a feature pass. Continue with the [chat contract walkthrough](contracts.md) before the local schema is finalized.
