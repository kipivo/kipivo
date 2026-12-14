# PostgreSQL regression procedures

[Foundation plan](../plans/foundation.md) · [Regression matrix](../verification.md#phase-01--regression-checks) · [API design](../api.md) · [HTTP acceptance](../e2e/foundation.md#e05-http-routing)

**Proposed checks.** The [current suite](../../apps/api/src/app.test.ts) covers the ordinary account flow. The fault scenarios below require additional test support. Use an isolated PostgreSQL instance with synthetic users and no access to development or production data. Keep the migration role and the test role separate where possible.

## R4 target validation

The [test URL check](../../packages/db/src/testing.ts) currently examines only the path. Use a disposable instance and a role restricted to the test database. Verify the migration destination separately. The [migration command](../../packages/db/src/migrate.ts) reads `DATABASE_URL` independently of the test selector.

The proposed test setup applies these checks before [handler creation](../../apps/api/src/app.test.ts) or fixture writes.

| Input                                                                 | Required behavior                                                                                                                |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `TEST_DATABASE_URL` absent, even with `DATABASE_URL` set              | Use PGlite and make zero external connections.                                                                                   |
| Explicit empty, malformed or wrong database URL                       | Reject before connecting. Never fall back to memory on an invalid explicit choice.                                               |
| Path `/kipivo_test` with a `dbname` override, repeated or encoded key | Reject before connecting. Start with no query parameters for this test-only path. Add options only through a reviewed allowlist. |
| Valid explicit URL                                                    | Read `current_database()` on the client that will run the suite. Continue only on an exact `kipivo_test` match.                  |
| Unexpected result or failed identity check                            | Close the client and fail setup. No fixtures, migrations or cleanup writes against the unexpected target.                        |

Use a fake connection factory to assert zero connection attempts for rejected inputs. Simulate the wrong database result with a test double. Never exercise the negative case against a real non-test database. The name check supplements instance isolation because two servers can use the same database name.

## R2 test command parity

The root `bun run test` currently runs through [Turbo](../../turbo.json) and filters the selector. Both paths can report green tests while exercising different backends. The isolated experiment scoped the following proposed task to the API. Keep the test uncached and limit credential visibility to that task. See [Turbo environment handling](https://turborepo.com/docs/crafting-your-repository/using-environment-variables).

```json
{
  "api#test": {
    "cache": false,
    "passThroughEnv": ["TEST_DATABASE_URL"]
  }
}
```

Use the same fixture with `bun run test:api`, `bun run test` and `bun run check`. For each, record the backend and a fixture count delta or a redacted assertion from the selected connection. Keep the selector out of unrelated tasks. Never print the URL. Close clients after each attempt and dispose of only the test-owned instance once verification is complete.

## R5 registration rollback

Use the actual [registration handler](../api.md#registration-transaction). Inspect fixture-scoped rows through an independent connection after each request settles. Use a fresh synthetic email per trial. The recovery step deliberately reuses the email from the failed attempt.

| Trial              | Controlled change                                                          | Required evidence                                                                                                    |
| ------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Happy path         | Register once and call `me()`                                              | One user, one credential account, a usable session for that identity                                                 |
| Credential failure | Fail the account insert after user creation inside the adapter transaction | Non-success response, no usable cookie, zero committed user, account or session rows for this identity               |
| Session failure    | Allow credential insertion and fail the initial session insert             | Same rollback guarantees. No orphaned credential                                                                     |
| Recovery           | Remove the fault and retry the same email                                  | A single identity can sign in and sign out normally                                                                  |
| Concurrency        | Release two registrations for one fresh email together                     | One committed identity and credential. The losing request cannot alter the winning credential or receive its session |

Inject faults only in the fixture. Verify the intended insert was reached so an unrelated validation error cannot pass the rollback check. Repeat [E06](../e2e/foundation.md#e06-sign-in-and-revocation) with no faults.

## R1 session renewal

Create independent sessions with equivalent expiry times. Put one pair inside the renewal window and leave a fresh session outside it. Use separate in-memory cookie jars and a controlled clock or fixture timestamps.

1. Call direct `get-session` on one aged session and RPC `me()` on the other. Compare database expiry and client cookie expiry before and after. Calling both routes with the same session could hide a missing renewal. Check the fresh control before advancing time and verify it avoids needless rotation.
2. Apply returned cookies to each jar. Advance beyond the original expiry while remaining inside the renewed lifetime. Both renewed identities must still work.
3. Interleave calls for two distinct users. Verify that each jar still identifies its owner. Preserve multiple cookie fields separately, including clearing cookies. Repeat after sign-out with the old cookie and require 401.
4. Retain only status codes, header counts, expiry deltas and identity-match booleans. Use [E06](../e2e/foundation.md#e06-sign-in-and-revocation) to verify transport behavior separately from handler tests.

## R8 database deadlines

Record the configured deadlines and an observation tolerance before starting. Set a separate outer test deadline that exceeds the expected driver failure. An outer timeout indicates a failed test.

| Stage   | Controlled condition                                                                                                                 | Required evidence                                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect | Use an unavailable disposable instance during startup                                                                                | Entry fails, closes the client and never announces readiness                                                                                                                                    |
| Queue   | Warm a pool of one. Reserve its only connection and submit another request with the queue limit shorter than the query limit         | Queue timeout occurs before execution. Release the reservation and verify the next request succeeds                                                                                             |
| Query   | Hold a conflicting lock on a fixture row from an independent connection. Wait until the lock is held before submitting the operation | Query timeout occurs after acquisition within `query_timeout` plus bounded `cancel_timeout` (or server `statement_timeout`). Release the lock, verify no unintended write and run a fresh query |

Release locks and reservations in fixture cleanup even on failure. Distinguish a transient storage error from an authentication rejection. Avoid replaying a timed-out write to discover whether it succeeded. Inspect the test row independently.
