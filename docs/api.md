# API and identity

## Existing service

The Bun service can run independently of the desktop. See [database and authentication setup](../README.md#database-and-authentication) for local commands. The development server and packaged server both route through the same [Hono application](../apps/api/src/app.ts).

| Boundary                                                                        | Current behavior                                                                                                                                                                             |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Vite and Nitro](../apps/api/vite.config.ts)                                    | Configures the Bun preset, entry and database plugin. Vite loads the root environment for dev and preview.                                                                                   |
| [Runtime environment](../apps/api/src/env.ts)                                   | Validates PostgreSQL and auth settings. The [listener](../apps/api/src/port.ts) is fixed to TCP port 3001.                                                                                   |
| [Startup](../apps/api/src/index.ts) and [shutdown](../apps/api/src/database.ts) | Check the database at startup, close on failure and release the client on shutdown. The server defaults to loopback.                                                                         |
| `GET /api/health`                                                               | Returns `{"ok":true}` while serving requests. It does not query the database on each call.                                                                                                   |
| `/api/auth/*`                                                                   | Better Auth handles account creation, email/password login, sessions and sign-out.                                                                                                           |
| `POST /api/rpc/*`                                                               | The oRPC handler receives Better Auth and request headers. [The router](../apps/api/src/rpc.ts) exposes `me()`.                                                                              |
| `GET`, `PUT` and `DELETE /api/sync/preferences`                                 | The [preference store](../packages/db/src/preferences.ts) reads, writes and clears a theme for the signed-in user. See [deletion and replay](plans/0.1.1.md#preference-deletion-and-replay). |

The [integration tests](../apps/api/src/app.test.ts) show how to call the typed client with a custom fetch transport. A valid session returns the user's ID, name and email. Missing or revoked sessions yield HTTP 401. Unknown paths remain outside the authentication handler.

Development, preview and the built API share port 3001. Use one at a time. The [Vite guard](../tools/vite-port.ts) checks CLI port arguments. The [runtime environment](../apps/api/src/env.ts) checks port and socket overrides. Leave `PORT`, `NITRO_PORT` and `NITRO_UNIX_SOCKET` unset for local development. Nitro can override the default host through `NITRO_HOST` or `HOST`. Verify the actual bind address when deploying.

Use [E05–E07](e2e/foundation.md#e05-http-routing) for HTTP and launcher acceptance. Exercise the network listener with an isolated session per test user. An in-process call to `createApi` verifies handler behavior only.

## API preview

**R9.** [Vite](../apps/api/vite.config.ts) loads the root environment when serving dev and preview. The built [start script](../apps/api/package.json) supplies the root file explicitly.

| Entry point               | Intended source                                                                                                                     | Failure behavior                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Vite dev and preview      | Resolve the workspace root from the config file. Load the active mode's server settings, giving existing process values precedence. | Reject a conflicting port before binding. Reject missing or invalid API settings before serving requests. |
| Built Bun service         | Use the runtime environment. The local start script also loads the root file.                                                       | Apply the same listener and API validation as development.                                                |
| Build and in-memory tests | No live database or auth credentials required                                                                                       | Build succeeds with server settings absent. No credentials enter client assets.                           |

Use one server-only loader for both Vite serve modes, and set `preview: { host: "127.0.0.1", cors: false }` to match `server` so Vite preview binds IPv4 loopback deterministically instead of `localhost` (`::1` on macOS). Copy only the exact [listener keys](../apps/api/src/port.ts), `DATABASE_URL`, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET`. Vite's prefix matching needs an exact-name filter. Keep `TEST_DATABASE_URL` confined to tests. Report invalid key names without values. Exercise [E07](e2e/foundation.md#e07-launcher-matrix) with a clean process environment so an inherited variable cannot hide a missing file.

## Registration transaction

**R5.** The [Better Auth Drizzle adapter](../packages/auth/src/server.ts) enables `transaction: true`. Use Better Auth's registration transaction for the user, password account and initial session. Preserve the [email and account constraints](../packages/db/src/schema.ts) and origin checks. No schema change is planned.

- A successful registration commits one user and its credential before the client receives a usable session. A competing registration for the same email cannot create another identity.
- On credential or session insertion failure, roll back that attempt. Return an error without a usable session. Do not delete by email to compensate because another request may own that record.
- Exercise the actual sign-up handler against a disposable database. Force the credential insert to fail after the user insert, then remove the fault and retry with the same email. Test a competing signup separately. See [R5](verification.md#phase-01--regression-checks).

## RPC session renewal

**R1.** The [RPC middleware](../apps/api/src/rpc.ts) collects renewal cookies in the request context. [Hono](../apps/api/src/app.ts) forwards them on the matched response. Keep the public `me()` result limited to `id`, `name` and `email`.

1. Use a request-scoped authentication helper. Call `getSession` with the inbound headers and `returnHeaders: true`. Read the session from `response` and collect each returned `Set-Cookie` separately.
2. Append the returned cookies to the matched RPC response for that request. Preserve separate header fields, including cookies that clear a session on a handled 401. Joining values with commas can corrupt expiry dates. Keep the oRPC status, body and other headers intact. Leave unmatched routes and the direct Better Auth handler unchanged. Keep cookie values out of payloads, logs and test artifacts.
3. Exercise a session due for renewal, one outside the renewal window, a revoked session and parallel calls by distinct users. Confirm both the database expiry and the client response. See [R1](verification.md#phase-01--regression-checks).

See Better Auth's [session refresh behavior](https://better-auth.com/docs/concepts/session-management) and [response header API](https://better-auth.com/docs/concepts/api). The [integration suite](../apps/api/src/app.test.ts) checks renewal, revocation and parallel requests.

## Adding a procedure

Derive the caller from a verified server session. Check resource ownership on the server before returning data or accepting a write. Validate inputs and return only fields the consumer needs. Request bodies cannot establish account identity. Keep origin checks enabled and exercise untrusted writes explicitly.

Use `@kipivo/auth/client` for browser authentication. Server code owns [Better Auth configuration](../packages/auth/src/server.ts), the Drizzle adapter and `@kipivo/db`. Use a type-only import for the RPC client type. Avoid bundling the server or secrets into a frontend.

Cover anonymous, authenticated and revoked access in the API tests. Add a second user when a resource belongs to one account. For a rejected write, verify that persisted data and sessions are unchanged.

## Data and operations

- The [schema](../packages/db/src/schema.ts) contains identity tables and a per-user theme preference. A login session has no ownership of a local chat transcript.
- Generate migrations with `bun run db:generate --name <name>`. Review SQL, snapshot, indexes, foreign keys and deletion behavior. Run `bun run db:check` and `bun run test:api`. Apply changes only to an explicitly designated database.
- Default API tests run migrations in PGlite. For PostgreSQL, use a disposable `kipivo_test` database. `DATABASE_URL` controls migrations. `TEST_DATABASE_URL` selects the integration test target for `bun run test:api`. [Turbo](verification.md#database-selection) passes the selector to `api#test`. Keep both separate from production.
- Deploy the full Nitro output with runtime environment variables behind a same-origin HTTPS proxy that can reach the loopback listener. Keep `BETTER_AUTH_URL` equal to the public origin. Add a separate dependency readiness probe if deployment needs ongoing database health checks.

## Database timeouts

**R8.** The [API client](../apps/api/src/database.ts) configures queue, query and cancel timeouts of 5, 10 and 2 seconds, plus a 10,000 ms statement timeout. The [migration command](../packages/db/src/migrate.ts) uses the [shared factory](../packages/db/src/index.ts) separately. Verify elapsed times on a controlled database.

| Wait                                          | Control                                                                                                    | Observable failure                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Establish a connection                        | Existing connection timeout                                                                                | Startup health check fails, the entry closes the client and startup exits                                    |
| Acquire a connection                          | Positive `queue_timeout` in seconds                                                                        | An operation waiting for a saturated pool fails within its budget                                            |
| Complete a query, including time spent queued | Positive `query_timeout` in seconds (plus bounded `cancel_timeout`; optionally server `statement_timeout`) | A blocked operation fails, cancels within its teardown budget and a subsequent independent query can succeed |

Choose production values from measured request and upstream deadlines. Because `postgres.js` `query_timeout` cancels on the client and waits up to `cancel_timeout` (default 5 seconds) before closing a stalled socket, configure a bounded `cancel_timeout` alongside `query_timeout` (and consider a server-side `statement_timeout` via connection parameters so abandoned server work terminates promptly). Record the configured limits and observed durations in [R8](verification.md#phase-01--regression-checks). Use shorter, explicit limits in the fixture. Verify each timer independently, including which one fires when both are active. Propagate a temporary service failure for unavailable storage. Avoid classifying it as an invalid login or automatically replaying an uncertain write. Record only the stage, elapsed time and error category.

## Email verification and recovery

The API imports [`@kipivo/email/env`](../packages/email/src/env.ts) to validate server settings with `@voidmix/env`. [Vite](../apps/api/vite.config.ts) uses the preset's keys to load the root `.env` during development. Both development and the [Bun server](../apps/api/src/index.ts) call `loadEmailEnv`. The API passes the validated settings to [`createMailer`](../packages/email/src/index.ts) and gives Better Auth only the resulting callback.

Choose one delivery provider in the API environment and restart the API. See [.env.example](../.env.example). Leave all `RESEND_*` and `SMTP_*` settings unset to keep password registration and login without email codes. Incomplete or mixed configuration fails startup.

| Provider | Required settings               | Delivery                                                                                                                                                                                                                             |
| -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Resend   | `RESEND_API_KEY`, `RESEND_FROM` | Use a plain sender address on a [verified domain](https://resend.com/docs/dashboard/domains/introduction). The API calls [Send Email](https://resend.com/docs/api-reference/emails/send-email) over HTTPS with a ten-second timeout. |
| SMTP     | `SMTP_HOST`, `SMTP_FROM`        | `SMTP_PORT` defaults to 587. Port 465 uses implicit TLS. Other ports require STARTTLS. Supply `SMTP_USER` and `SMTP_PASSWORD` together for authenticated relays.                                                                     |

Keep the Resend key in the API environment. The API sends the recipient address and code to the configured provider. The client receives the same capability flag for either provider. If delivery fails, the API does not automatically switch providers or send a second message. A Resend message ID confirms acceptance. Check the recipient inbox to verify delivery.

`GET /api/auth/capabilities` exposes only `emailCodes`. When enabled, [Better Auth](../packages/auth/src/server.ts) requires a verified address. Sign-up sends a six-digit code. Existing unverified accounts can request a code on the login page. Enter it within five minutes, then sign in. Password recovery uses a separate code and invalidates previous sessions on success. Verify delivery with a test mailbox before enabling email codes in production. Delivery errors use a generic log entry. Keep addresses, credentials and codes out of logs.

Both desktop and browser requests to auth POST endpoints must carry the configured origin or the paired Vite origin in development. The server stores hashed codes and limits verification attempts to three. Tests inject an in-memory sender.

## Desktop sign-in

The [account screen](../apps/desktop/src/features/auth/auth-view.tsx) supports email and password. Browser requests use the same-origin development proxy. Native requests use the [Go account client](../apps/desktop/internal/account/client.go), which stores the session credential in the macOS Keychain. [E19](e2e/later.md#e19-account-access) covers the remaining packaged session and revocation checks. Keep origin and CSRF checks enabled.

For a future OAuth flow, evaluate the system browser with Authorization Code and PKCE, a registered redirect, verified state, and single-use callback handling. Follow [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252). Select the callback transport and device credential mechanism during that experiment. Today's email/password service has no third-party OAuth provider configured.

## Optional theme sync

The [preference store](../packages/db/src/preferences.ts) checks `expectedRevision` on both writes and deletion. A deletion advances the revision and keeps a tombstone with `synced: false`. Stale requests return HTTP 409 with `current`. An explicit later write can re-enable sync against the new revision.

The [native account bridge](../apps/desktop/account_bridge.go) persists one pending change per API origin and verified user before dispatch. Opening the account view retries pending work after session verification. While that view stays open, connectivity events, a 30-second timer for pending changes and manual retry can resume delivery. A conflict shows both values. Keeping the server version drops the pending change. Applying the local version resubmits against the displayed server revision. Choosing to apply a confirmed theme to this device is separate from sign-in and sync. Browser previews submit directly.

Do not replicate provider credentials, local paths, approvals or task permissions by default. Review consent, data export, encryption and deletion propagation before adding messages or attachments. A remote run requesting a local capability still goes through [desktop policy](permissions.md).
