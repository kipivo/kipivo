# API and identity

## Existing service

The Bun service can run independently of the desktop. See [database and authentication setup](../README.md#database-and-authentication) for local commands. The development server and packaged server both route through the same [Hono application](../apps/api/src/app.ts).

| Boundary                                                                        | Current behavior                                                                                                                                                                             |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Vite and Nitro](../apps/api/vite.config.ts)                                    | Configures the Bun preset, entry and database plugin. Vite loads the root environment for dev and preview.                                                                                   |
| [Runtime environment](../apps/api/src/env.ts)                                   | Validates PostgreSQL and auth settings. The [listener](../apps/api/src/port.ts) is fixed to TCP port 3001.                                                                                   |
| [Startup](../apps/api/src/index.ts) and [shutdown](../apps/api/src/database.ts) | Check the database at startup, close on failure and release the client on shutdown. The server defaults to loopback.                                                                         |
| `GET /api/health`                                                               | Returns `{"ok":true}` while serving requests. It does not query the database on each call.                                                                                                   |
| `/api/auth/*`                                                                   | Better Auth handles account creation, password and OAuth sign-in, sessions and sign-out.                                                                                                     |
| `POST /api/rpc/*`                                                               | The oRPC handler receives Better Auth and request headers. [The router](../apps/api/src/rpc.ts) exposes `me()`.                                                                              |
| `GET`, `PUT` and `DELETE /api/sync/preferences`                                 | The [preference store](../packages/db/src/preferences.ts) reads, writes and clears a theme for the signed-in user. See [deletion and replay](plans/0.1.1.md#preference-deletion-and-replay). |

The [integration tests](../apps/api/src/app.test.ts) show how to call the typed client with a custom fetch transport. A valid session returns the user's ID, name and email. Missing or revoked sessions yield HTTP 401. Unknown paths remain outside the authentication handler. Sync and RPC writes require a trusted `Origin` and `Content-Type: application/json`. The input-free `me()` RPC may omit the media type when it sends no body. The same origin rule applies to it.

Development, preview and the built API share port 3001. Use one at a time. The [Vite guard](../tools/vite-port.ts) checks CLI port arguments. The [runtime environment](../apps/api/src/env.ts) checks port and socket overrides. Leave `PORT`, `NITRO_PORT` and `NITRO_UNIX_SOCKET` unset for local development. Nitro can override the default host through `NITRO_HOST` or `HOST`. Verify the actual bind address when deploying.

Use [E05–E07](e2e/foundation.md#e05-http-routing) for HTTP and launcher acceptance. Exercise the network listener with an isolated session per test user. An in-process call to `createApi` verifies handler behavior only.

## API preview

**R9.** [Vite](../apps/api/vite.config.ts) loads the root environment when serving dev and preview. The built [start script](../apps/api/package.json) supplies the root file explicitly.

| Entry point               | Intended source                                                                                                                     | Failure behavior                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Vite dev and preview      | Resolve the workspace root from the config file. Load the active mode's server settings, giving existing process values precedence. | Reject a conflicting port before binding. Reject missing or invalid API settings before serving requests. |
| Built Bun service         | Use the runtime environment. The local start script also loads the root file.                                                       | Apply the same listener and API validation as development.                                                |
| Build and in-memory tests | No live database or auth credentials required                                                                                       | Build succeeds with server settings absent. No credentials enter client assets.                           |

Each package exports a named preset and a zero-argument `envs()` reader. The [database package](../packages/db/src/env.ts) exports `databaseEnv` and uses `envs()` for migrations. The [API](../apps/api/src/env.ts) imports the presets and composes them with `extends`.

```ts
export const apiEnv = definePreset({
  id: "api",
  extends: [databaseEnv, listenerEnv, emailEnv, socialEnv],
  server: {
    BETTER_AUTH_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
  },
});

export const envs = () => createEnv(apiEnv);
```

Importing a preset reads no credentials. Each call to `envs()` returns the current validated fields, such as `envs().DATABASE_URL`. The [server runtime](../apps/api/src/runtime.ts) shares one startup snapshot after checking listener settings, mail configuration and OAuth pairs.

Vite uses `Object.keys(apiEnv.server)` to discover inherited keys. Vite reads the workspace environment by mode, gives existing process values priority and filters prefix matches to exact server keys from those presets. It validates the combined values before copying any missing keys to the process. The build skips runtime validation. Keep `TEST_DATABASE_URL` confined to tests and report invalid keys without values. Exercise [E07](e2e/foundation.md#e07-launcher-matrix) with a clean process environment so an inherited variable cannot hide a missing file.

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

The API imports [`@kipivo/email/env`](../packages/email/src/env.ts) to validate server settings with `@voidmix/env`. [Vite](../apps/api/vite.config.ts) uses the preset's keys to load the root `.env` during development. During startup, `loadApiEnv()` calls `envs()` and passes the validated mail fields to `resolveEmailEnv`. The API passes the validated settings to [`createMailer`](../packages/email/src/index.ts) and gives Better Auth only the resulting callback.

Choose one delivery provider in the API environment and restart the API. See [.env.example](../.env.example). Leave all `RESEND_*` and `SMTP_*` settings unset to keep password registration and login without email codes. Incomplete or mixed configuration fails startup.

| Provider | Required settings               | Delivery                                                                                                                                                                                                                             |
| -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Resend   | `RESEND_API_KEY`, `RESEND_FROM` | Use a plain sender address on a [verified domain](https://resend.com/docs/dashboard/domains/introduction). The API calls [Send Email](https://resend.com/docs/api-reference/emails/send-email) over HTTPS with a ten-second timeout. |
| SMTP     | `SMTP_HOST`, `SMTP_FROM`        | `SMTP_PORT` defaults to 587. Port 465 uses implicit TLS. Other ports require STARTTLS by default. Supply `SMTP_USER` and `SMTP_PASSWORD` together for authenticated relays.                                                          |

Keep the Resend key in the API environment. The API sends the recipient address and code to the configured provider. The client receives the same capability flag for either provider. If delivery fails, the API does not automatically switch providers or send a second message. A Resend message ID confirms acceptance. Check the recipient inbox to verify delivery.

`GET /api/auth/capabilities` returns `emailCodes` and enabled provider names. When email codes are enabled, [Better Auth](../packages/auth/src/server.ts) requires a verified address. Sign-up sends a six-digit code. Existing unverified accounts can request a code on the login page. Enter it within five minutes, then sign in. Password recovery uses a separate code and invalidates previous sessions on success. Verify delivery with a test mailbox before enabling email codes in production.

For a local test relay without STARTTLS, set `SMTP_ALLOW_PLAINTEXT_LOCAL=true` with `SMTP_HOST=127.0.0.1` or `::1` and a port such as `1025`. This option rejects credentials and port 465. Delivery logs contain only the provider, a predefined reason and an optional numeric status. Keep relay messages, addresses and codes out of logs.

Both desktop and browser requests to auth POST endpoints must carry the configured origin or the paired Vite origin in development. The server stores hashed codes and limits verification attempts to three. Tests inject an in-memory sender.

## Desktop sign-in

The [account screen](../apps/desktop/src/features/auth/auth-view.tsx) supports email and password. Browser requests use the same-origin development proxy. Native requests use the [Go account client](../apps/desktop/internal/account/client.go), which stores the session credential in the macOS Keychain. [E19](e2e/later.md#e19-account-access) covers the remaining packaged session and revocation checks. Keep origin and CSRF checks enabled.

## Google and GitHub sign-in

The [auth router](../apps/api/src/routes/auth/index.ts) checks POST origins before dispatching to [desktop OAuth](../apps/api/src/routes/auth/desktop-oauth.ts), [login methods](../apps/api/src/routes/auth/login-methods.ts) or Better Auth. Desktop and browser flows share the provider callback URL. Keep the Better Auth handler last so browser callbacks without a desktop marker reach it.

Use [Google Cloud credentials](https://console.cloud.google.com/apis/credentials) to register a **Web application** and [GitHub developer settings](https://github.com/settings/applications/new) to register an **OAuth App**. Better Auth on the account service is the registered client for both the desktop and the web app. Register the exact callback for each environment.

| Provider                                                     | Server environment                            | Local callback                                   |
| ------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------ |
| [Google](https://better-auth.com/docs/authentication/google) | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` | `http://127.0.0.1:3001/api/auth/callback/google` |
| [GitHub](https://better-auth.com/docs/authentication/github) | `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` | `http://127.0.0.1:3001/api/auth/callback/github` |

For production use the HTTPS origin in `BETTER_AUTH_URL` in place of `http://127.0.0.1:3001`. Use separate development and production credentials. Keep callback matching exact. The temporary desktop port is only for the final handoff.

Configure either pair or both in the API environment. For local development use the root `.env` and restart `bun run dev:api`. A separately installed service reads its own environment. The [server loader](../apps/api/src/social-env.ts) rejects partial pairs. Do not set a `VITE_` prefix. Check `GET /api/auth/capabilities` after restart. Missing providers stay hidden, and a service with neither pair still supports email. The [Google icon](https://developers.google.com/identity/branding-guidelines) and [GitHub mark](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg) ship locally with the UI.

### Login and handoff

- Web sign-in and linking use the Better Auth client with the current web origin. A successful sign-in returns to `/`. Linking returns to `/login` with the account panel visible. Provider errors map to local messages. The API checks trusted origins on POST, including requests without a session.
- On desktop [Go](../apps/desktop/internal/account/browser.go) binds `127.0.0.1` on a temporary port and sends an S256 challenge to `POST /api/auth/desktop/start`. Better Auth creates its own provider PKCE challenge and signed state cookie. Go keeps the cookie and the local verifier in memory. Only the expected provider HTTPS authorization URL with the configured redirect is opened in the system browser. See [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252).
- The [API](../packages/auth/src/desktop.ts) distinguishes a desktop callback by a five-minute single-use state record. For that flow it encrypts the provider callback and redirects only an opaque ticket and state to the loopback listener. `POST /api/auth/desktop/exchange` consumes the ticket under its PKCE challenge within 60 seconds. Better Auth then validates the original state cookie and exchanges the provider code. A successful login returns only the signed Kipivo session cookie to Go for Keychain storage and verification. Cookie caching is disabled so revocation checks consult the session store. The WebView receives the user projection only. Do not log query strings, cookies, provider payloads or authorization URLs.
- An existing address requires explicit linking from the original account. The provider must confirm the same email. The account hook discards provider tokens. `GET /api/auth/methods` returns display metadata and opaque link IDs. Web and desktop linking both enter Better Auth’s `/link-social` handler, where the same session freshness requirement applies as on `POST /api/auth/methods/unlink`. The [database transaction](../packages/db/src/login-methods.ts) locks the owner row before counting usable methods, so concurrent unlinks cannot remove the last one. The default unlink endpoint is disabled.

See [the 0.1.23 evidence](verification/0.1.23.md) and [E19](e2e/later.md#e19-account-access) for repeatable checks.

## Optional theme sync

The [preference store](../packages/db/src/preferences.ts) checks `expectedRevision` on both writes and deletion. A deletion advances the revision and keeps a tombstone with `synced: false`. Stale requests return HTTP 409 with `current`. An explicit later write can re-enable sync against the new revision.

The [native account bridge](../apps/desktop/account_bridge.go) persists one pending change per API origin and verified user before dispatch. Opening the account view retries pending work after session verification. While that view stays open, connectivity events, a 30-second timer for pending changes and manual retry can resume delivery. A conflict shows both values. Keeping the server version drops the pending change. Applying the local version resubmits against the displayed server revision. Choosing to apply a confirmed theme to this device is separate from sign-in and sync. Browser previews submit directly.

Do not replicate provider credentials, local paths, approvals or task permissions by default. Review consent, data export, encryption and deletion propagation before adding messages or attachments. A remote run requesting a local capability still goes through [desktop policy](permissions.md).
