# API and identity

## Existing service

The Bun service can run independently of the desktop. See [database and authentication setup](../README.md#database-and-authentication) for local commands. The development server and packaged server both route through the same [Hono application](../apps/api/src/app.ts).

| Boundary                                                                        | Current behavior                                                                                                     |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [Vite and Nitro](../apps/api/vite.config.ts)                                    | Configures the Bun preset, entry and database plugin. Vite loads the root environment in development.                |
| [Runtime environment](../apps/api/src/env.ts)                                   | Validates PostgreSQL and auth settings. The [listener](../apps/api/src/port.ts) is fixed to TCP port 3001.           |
| [Startup](../apps/api/src/index.ts) and [shutdown](../apps/api/src/database.ts) | Check the database at startup, close on failure and release the client on shutdown. The server defaults to loopback. |
| `GET /api/health`                                                               | Returns `{"ok":true}` while serving requests. It does not query the database on each call.                           |
| `/api/auth/*`                                                                   | Better Auth handles account creation, email/password login, sessions and sign-out.                                   |
| `POST /api/rpc/*`                                                               | The oRPC handler receives Better Auth and request headers. [The router](../apps/api/src/rpc.ts) exposes `me()`.      |

The [integration tests](../apps/api/src/app.test.ts) show how to call the typed client with a custom fetch transport. A valid session returns the user's ID, name and email. Missing or revoked sessions yield HTTP 401. Unknown paths remain outside the authentication handler.

Development, preview and the built API share port 3001. Use one at a time. The [Vite guard](../tools/vite-port.ts) checks CLI port arguments. The [runtime environment](../apps/api/src/env.ts) checks port and socket overrides. Leave `PORT`, `NITRO_PORT` and `NITRO_UNIX_SOCKET` unset for local development. Nitro can override the default host through `NITRO_HOST` or `HOST`. Verify the actual bind address when deploying.

Use [E05–E07](e2e/foundation.md#e05-http-routing) for HTTP and launcher acceptance. Exercise the network listener with an isolated session per test user. An in-process call to `createApi` verifies handler behavior only.

## API preview

**R9 proposal.** [Vite](../apps/api/vite.config.ts) currently loads root settings only for development. A direct preview from `apps/api` with only the repository's root `.env` can fail before it serves a request. The built [start script](../apps/api/package.json) already supplies the root file explicitly.

| Entry point               | Intended source                                                                                                                     | Failure behavior                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Vite dev and preview      | Resolve the workspace root from the config file. Load the active mode's server settings, giving existing process values precedence. | Reject a conflicting port before binding. Reject missing or invalid API settings before serving requests. |
| Built Bun service         | Use the runtime environment. The local start script also loads the root file.                                                       | Apply the same listener and API validation as development.                                                |
| Build and in-memory tests | No live database or auth credentials required                                                                                       | Build succeeds with server settings absent. No credentials enter client assets.                           |

Use one server-only loader for both Vite serve modes, and set `preview: { host: "127.0.0.1", cors: false }` to match `server` so Vite preview binds IPv4 loopback deterministically instead of `localhost` (`::1` on macOS). Copy only the exact [listener keys](../apps/api/src/port.ts), `DATABASE_URL`, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET`. Vite's prefix matching needs an exact-name filter. Keep `TEST_DATABASE_URL` confined to tests. Report invalid key names without values. Exercise [E07](e2e/foundation.md#e07-launcher-matrix) with a clean process environment so an inherited variable cannot hide a missing file.

## Registration transaction

**R5 proposal.** Enable `transaction: true` in the [Better Auth Drizzle adapter](../packages/auth/src/server.ts). Use Better Auth's registration transaction for the user, password account and initial session. Preserve the [email and account constraints](../packages/db/src/schema.ts) and origin checks. No schema change is planned.

- A successful registration commits one user and its credential before the client receives a usable session. A competing registration for the same email cannot create another identity.
- On credential or session insertion failure, roll back that attempt. Return an error without a usable session. Do not delete by email to compensate because another request may own that record.
- Exercise the actual sign-up handler against a disposable database. Force the credential insert to fail after the user insert, then remove the fault and retry with the same email. Test a competing signup separately. See [R5](verification.md#phase-01--regression-checks).

## RPC session renewal

**R1 is open.** [The router](../apps/api/src/rpc.ts) currently reads the session object. [The HTTP handler](../apps/api/src/app.ts) returns the oRPC response without propagating the session response headers. The browser can lose access at its original cookie expiry even when active requests have extended the server record.

The proposed fix applies to all authenticated procedures. Keep the public `me()` result limited to `id`, `name` and `email`. Hono owns the outgoing HTTP response. A request-local collector in the oRPC context bridges the two layers and is discarded after the response.

1. Use a request-scoped authentication helper. Call `getSession` with the inbound headers and `returnHeaders: true`. Read the session from `response` and collect each returned `Set-Cookie` separately.
2. Append the returned cookies to the matched RPC response for that request. Preserve separate header fields, including cookies that clear a session on a handled 401. Joining values with commas can corrupt expiry dates. Keep the oRPC status, body and other headers intact. Leave unmatched routes and the direct Better Auth handler unchanged. Keep cookie values out of payloads, logs and test artifacts.
3. Exercise a session due for renewal, one outside the renewal window, a revoked session and parallel calls by distinct users. Confirm both the database expiry and the client response. See [R1](verification.md#phase-01--regression-checks).

See Better Auth's [session refresh behavior](https://better-auth.com/docs/concepts/session-management) and [response header API](https://better-auth.com/docs/concepts/api). The isolated prototype covered renewal and revocation. Shared middleware and regression tests remain pending.

## Adding a procedure

Derive the caller from a verified server session. Check resource ownership on the server before returning data or accepting a write. Validate inputs and return only fields the consumer needs. Request bodies cannot establish account identity. Keep origin checks enabled and exercise untrusted writes explicitly.

Use `@kipivo/auth/client` for browser authentication. Server code owns [Better Auth configuration](../packages/auth/src/server.ts), the Drizzle adapter and `@kipivo/db`. Use a type-only import for the RPC client type. Avoid bundling the server or secrets into a frontend.

Cover anonymous, authenticated and revoked access in the API tests. Add a second user when a resource belongs to one account. For a rejected write, verify that persisted data and sessions are unchanged.

## Data and operations

- The [schema](../packages/db/src/schema.ts) contains `user`, `session`, `account` and `verification`. These are identity records. A login session has no ownership of a local chat transcript.
- Generate migrations with `bun run db:generate --name <name>`. Review SQL, snapshot, indexes, foreign keys and deletion behavior. Run `bun run db:check` and `bun run test:api`. Apply changes only to an explicitly designated database.
- Default API tests run migrations in PGlite. For PostgreSQL, use a disposable `kipivo_test` database. `DATABASE_URL` controls migrations. `TEST_DATABASE_URL` selects the integration test target for `bun run test:api`. The [Turbo path](verification.md#database-selection) currently filters it. Keep both separate from production.
- Deploy the full Nitro output with runtime environment variables behind a same-origin HTTPS proxy that can reach the loopback listener. Keep `BETTER_AUTH_URL` equal to the public origin. Add a separate dependency readiness probe if deployment needs ongoing database health checks.

## Database timeouts

**R8 proposal.** The [shared database factory](../packages/db/src/index.ts) serves both the API and [migration command](../packages/db/src/migrate.ts). Apply finite limits to the [API client](../apps/api/src/database.ts) through Voidmix's `postgresOptions`. Keep migration limits separate so a short request deadline cannot interrupt schema work.

| Wait                                          | Control                                                                                                    | Observable failure                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Establish a connection                        | Existing connection timeout                                                                                | Startup health check fails, the entry closes the client and startup exits                                    |
| Acquire a connection                          | Positive `queue_timeout` in seconds                                                                        | An operation waiting for a saturated pool fails within its budget                                            |
| Complete a query, including time spent queued | Positive `query_timeout` in seconds (plus bounded `cancel_timeout`; optionally server `statement_timeout`) | A blocked operation fails, cancels within its teardown budget and a subsequent independent query can succeed |

Choose production values from measured request and upstream deadlines. Because `postgres.js` `query_timeout` cancels on the client and waits up to `cancel_timeout` (default 5 seconds) before closing a stalled socket, configure a bounded `cancel_timeout` alongside `query_timeout` (and consider a server-side `statement_timeout` via connection parameters so abandoned server work terminates promptly). Record the configured limits and observed durations in [R8](verification.md#phase-01--regression-checks). Use shorter, explicit limits in the fixture. Verify each timer independently, including which one fires when both are active. Propagate a temporary service failure for unavailable storage. Avoid classifying it as an invalid login or automatically replaying an uncertain write. Record only the stage, elapsed time and error category.

## Desktop sign-in proposal

Browser preview, `mygo://localhost/` and the HTTPS API have distinct origins. The in-process tests cannot demonstrate native cookie handling or callback delivery. Validate packaged sign-in on each supported platform before enabling an account screen. Do not relax CSRF checks or allow arbitrary origins to make a preview pass.

For a future OAuth flow, evaluate the system browser with Authorization Code and PKCE, a registered redirect, verified state, and single-use callback handling. Follow [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252). Select the callback transport and device credential mechanism during that experiment. Today's email/password service has no third-party OAuth provider configured.

## Optional sync proposal

Keep sign-in and sync consent separate. Start with one preference scoped to an account and device. Specify a stable record ID, server revision, idempotency key, deletion marker, and a conflict result before writing a client. A reconnect must tolerate duplicate deliveries. Isolate pending writes by account and stop sending on sign-out or revocation.

Do not replicate provider credentials, local paths, approvals or task permissions by default. Review consent, data export, encryption and deletion propagation before adding messages or attachments. A remote run requesting a local capability still goes through [desktop policy](permissions.md).
