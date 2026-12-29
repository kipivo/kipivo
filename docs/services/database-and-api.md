# PostgreSQL, authentication and API

## Try the app in memory

From the repository root, run `bun run cli doctor env --service api`. Look for `DATABASE_URL` marked `temporary` before starting the console.

```sh
bun run dev:web
```

This starts **both** Web on `http://127.0.0.1:3100` and API on `http://127.0.0.1:3101`. Web forwards `/api/*` to the API. Starting `bun run dev:api` alongside it would compete for the API port. For separate processes, pair `bun run dev:api` with `bun run --filter web dev`.

Without a configured `DATABASE_URL`, the [development API](../../apps/api/src/database.ts) starts a migrated in-memory PGlite database and generates temporary secrets for any missing keys. Accounts, sessions, preferences and saved search credentials disappear when the API restarts. For persistence, choose [local Compose](#keep-local-accounts-with-docker) or [managed PostgreSQL](#use-an-existing-postgresql-server).

If the diagnostic reports a configured database, check its source before starting. You can explicitly select PGlite for one session in a POSIX shell with `DATABASE_URL= bun run dev:web`. This overrides database selection only. OAuth, email, search and relay settings can still enable external requests.

Loopback `APP_URL` and `API_URL` select the browser origin and proxy destination, including the local ports. Restart both processes when changing these settings. For a second checkout, choose distinct ports.

```sh
APP_URL=http://127.0.0.1:4100 API_URL=http://127.0.0.1:4101 bun run dev:web
```

For local Relay, set `RELAY_URL=ws://127.0.0.1:4102` and a separate `RELAY_TICKET_SECRET` of at least 32 characters in the root `.env`. Run `bun run dev:relay` separately. The API and Relay must use the same secret.

## Check service settings

Run the diagnostic from the workspace root. It reports field names, sources, defaults, shell overrides and configuration issues. It never prints values, reads the database or contacts providers. An invalid configuration exits with status 1.

```sh
bun run cli doctor env
bun run cli doctor env --service web --json
bun run cli doctor env --service api --production
```

Select `api`, `web`, `docs` or `relay` to check one service. The [diagnostic](../../scripts/workspace/doctor-env.ts) checks configuration only. Verify the intended server and database privately before any migration.

| Process                                        | Where settings come from, highest priority first                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Vite development for API, Web and Docs         | Process environment, then root `.env.development.local`, `.env.development`, `.env.local`, `.env` |
| Relay development and local `start:*` commands | Process environment, then root `.env`                                                             |
| `bun run db:migrate` in a checkout             | Exported `DATABASE_URL`, otherwise the root `.env` URL if it matches API development              |
| `bun run db:setup` and `bun run db:up`         | Saved local Compose URL or a first-run local URL. An exported URL must agree with any saved URL.  |
| `doctor env --production` and runtime images   | Process environment only                                                                          |

Only declared service settings are imported from checkout files. Existing process variables, including explicit empty strings, win in the service loaders. `PORT`, `HOST` and Nitro overrides are process-only. For local Vite Web and API listeners, select ports with the loopback URL settings above.

**Database selection.** The development API ignores `apps/api/.env` for database selection. Without an exported `DATABASE_URL`, Compose and [checkout migrations](../../scripts/database/migrate.ts) stop if a development override selects a different database from the root `.env`. A URL set only in `.env.local` or a development file cannot select a migration target. Remove unintended overrides or explicitly export the intended target for `db:migrate`. Restart the API after changing its settings.

An empty exported `DATABASE_URL` selects PGlite in development and blocks `db:up`, `db:setup` and `db:migrate`. Unset the variable to resume file-based selection.

For production checks, use a source checkout with the target environment injected. Request `--service relay --production` to require the relay ticket secret. Relay is optional in a whole-workspace check.

## Keep local accounts with Docker

Use a local Docker engine with [Compose support for `up --wait`](https://docs.docker.com/reference/cli/docker/compose/up/). For a first setup, start in a fresh checkout without a root `.env` or exported `DATABASE_URL`.

```sh
bun run db:setup
bun run dev:web
```

The [Compose helper](../../scripts/database/compose.ts) generates a private, Git-ignored `.env` with independent random database and authentication secrets on first setup or startup. It reads the database port and password from `DATABASE_URL`. Keep this file with the volume. The [PostgreSQL image](https://hub.docker.com/_/postgres) initializes its password only when the volume is first created.

| Command               | Effect                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `bun run db:setup`    | Wait for PostgreSQL 17, verify the published address and apply pending migrations.                          |
| `bun run db:up`       | Start or resume PostgreSQL without applying migrations. The default address is `127.0.0.1:55431`.           |
| `bun run db:down`     | Stop and remove the project's container and network. Retain the local volume and `.env`.                    |
| `bun run db:generate` | Generate a migration and snapshot after editing `packages/db/src/schema.ts`. Review both before committing. |
| `bun run db:check`    | Check the migration snapshots offline.                                                                      |
| `bun run db:migrate`  | Apply migrations to the explicit `DATABASE_URL` in the shell or root `.env`. Check the target first.        |

For a second checkout, supply distinct ports on first setup. Compose accepts `postgresql://kipivo:<password>@127.0.0.1:<port>/kipivo` or the equivalent `postgres://` URL. Percent-encode special characters in the password. Use the next section for other hosts, users, databases or connection options.

```sh
DATABASE_URL="postgresql://kipivo:$(bun -p 'crypto.randomUUID()')@127.0.0.1:55432/kipivo" \
  APP_URL=http://127.0.0.1:4100 API_URL=http://127.0.0.1:4101 bun run db:setup
```

**Existing checkout.** Setup preserves an existing root `.env` and requires it to contain a matching local database URL. A file containing only application settings will block setup. If the volume exists but its configuration is missing, restore the original `.env`.

**Moving a checkout.** The project name depends on the checkout path. Back up the database and secrets and run `bun run db:down` before moving it. The new path selects a different volume. Restore the database there to keep the previous data.

## Use an existing PostgreSQL server

Use [the environment template](../../.env.example) for a separately managed database. In production, supply these values through the deployment environment.

- Set `DATABASE_URL` to a PostgreSQL connection string for the API and the migration job.
- Set `APP_URL` on the API to the public web origin used for sign-in and origin checks. Use HTTPS outside local development. Include the port when relevant and omit paths, query strings and fragments.
- Generate a persistent `BETTER_AUTH_SECRET` for the API. The validator requires at least 32 characters. Use 32 random bytes encoded as base64url and store the result in a secret manager. Changing it invalidates signed cookies and affects stored OAuth tokens.
- Give the API a persistent `CREDENTIALS_KEY` generated from exactly 32 random bytes and encoded as base64url. Store it in the same secret manager. It encrypts provider keys before they enter PostgreSQL, and changing it without a rotation plan makes existing credential ciphertext unreadable.
- Set `API_URL` on the web server to the internal API origin. The web application forwards same-origin authentication and RPC requests. The browser never needs database credentials or the Better Auth secret.

Persistent database startup requires a reachable PostgreSQL server and the authentication and encryption settings above. Starting the server does not apply migrations. The production build has no in-memory fallback.

For a source checkout, inspect the [migration SQL and snapshots](../../packages/db/drizzle/) and verify the selected database and restore plan first. Supply `DATABASE_URL` through the migration job's environment and run this from the repository root.

```sh
bun run db:migrate
```

`bun run cli db migrate` and `bun run --filter @kipivo/db db:migrate` use the same checks. An exported target wins over checkout files. If your job must fail when the variable is missing, use `bun --no-env-file packages/db/src/migrate.ts` to require an environment-only target. Keep connection strings out of shell history and build logs. For a deployed image, use the [bundled migration](#railway-deployments).

The [browser test configuration](../../playwright.config.ts) uses PGlite by default. A nonempty `E2E_DATABASE_URL` selects built services and a persistent database. Use a dedicated disposable database, build the services and migrate that same target first. The [browser CI job](../../.github/workflows/ci.yml) maps its test URL to `DATABASE_URL` for the migration step. The migration command does not read `E2E_DATABASE_URL` itself.

### Migrating existing service settings

| Previous setting                  | Current setting | Where to set it                                                              |
| --------------------------------- | --------------- | ---------------------------------------------------------------------------- |
| `BETTER_AUTH_URL` and `WEB_PORT`  | `APP_URL`       | Public web origin for the API and desktop, local web listener in development |
| `API_UPSTREAM_URL` and `API_PORT` | `API_URL`       | Web server's API destination, local API listener in development              |
| `RELAY_PORT`                      | `RELAY_URL`     | Optional WebSocket origin on the API and relay                               |

Legacy origins remain readable. Set the new name to the same origin before removing the old name. Conflicting origins stop startup or forwarding. A loopback URL sets the local port, so you can remove the old port field. For a public or private network origin, a legacy port still controls the local listener until the platform supplies `PORT`.

### Renaming an existing credential key

Rename `KIPIVO_CREDENTIALS_KEY` to `CREDENTIALS_KEY` in the API environment and keep its value unchanged. The API still accepts the previous name during migration. If both values are set and differ, startup fails to prevent writes with the wrong key. Renaming the variable requires no database migration.

### Railway deployments

Use the repository root as each image's build context. Leave the start command unset to use the image's `CMD`. Use the platform-provided `PORT` for each service.

| Image                                  | Default port | Probe        | Deployment setting                                                                                     |
| -------------------------------------- | ------------ | ------------ | ------------------------------------------------------------------------------------------------------ |
| [API](../../docker/Dockerfile.api)     | 3101         | `/api/ready` | Set the public web origin as `APP_URL`. Run the migration below before starting the API.               |
| [Web](../../docker/Dockerfile.web)     | 3100         | `/`          | Set `API_URL` to the API's private origin and actual listening port.                                   |
| [Docs](../../docker/Dockerfile.docs)   | 3200         | `/`          | Deploy independently without API or database credentials.                                              |
| [Relay](../../docker/Dockerfile.relay) | 3102         | `/ready`     | Share `RELAY_TICKET_SECRET` with the API and set the public `wss://` origin in `RELAY_URL` on the API. |

Use this pre-deploy command **only in the API image** after confirming its `DATABASE_URL`.

```sh
bun --no-env-file packages/db/src/migrate.mjs
```

The API runtime image starts in `/app` and includes the migration bundle and SQL under `/app/packages/db`. It does not include the workspace CLI. Check the pre-deploy command against the image when rolling back.

#### GitHub autodeploys

For previews, select the `canary` branch of [kipivo/kipivo](https://github.com/kipivo/kipivo) and use the repository root as the build context for each service. Confirm the repository, revision and target environment for each service. A configuration still tracking the retired repository will miss changes here.

Run `bun run cli ci railway-paths` from the repository root to print the expected [Railway watch paths](https://docs.railway.com/deployments/monorepo#watch-paths) by service. The command reads local Dockerfiles and does not contact Railway. After changing build inputs, compare the output with each affected service's **Watch Paths** and replace its list if needed. Review both the deployed and incoming revisions when rolling out changes.

Railway records `No changes to watched files` for commits outside a service's build inputs, including changes limited to the root Playwright configuration. A skipped commit does not retry an earlier startup failure. After repairing configuration, deploy the intended commit for the affected service and verify its active revision and health. For API versions that predate `/api/ready`, keep `/api/health` until the new route is deployed.

During a rolling upgrade, keep `CREDENTIALS_KEY` on the API service and point `KIPIVO_CREDENTIALS_KEY` to `${{CREDENTIALS_KEY}}` using a Railway variable reference. Remove the alias only after all deployable versions use the new name. Preserve the original encryption key whenever credentials exist.

## Service status and updates

Use `GET /api/health` for API liveness. It can return 200 even when a migration is missing. [Readiness](../../apps/api/src/routes/system.ts) at `GET /api/ready` [checks read access](../../packages/db/src/index.ts) to seven authentication, device, preference and credential tables without fetching rows. It returns 503 on database errors or after two seconds. Concurrent checks share one pending query. A successful probe cannot verify write permissions, credentials, column compatibility or upstream connectivity. Relay exposes `/health` for liveness and `/ready` for ticket configuration.

`GET /api/capabilities`, `GET /api/v1/capabilities` and the `capabilities` RPC return the same public provider list and email, relay and web search availability. The existing `authCapabilities` RPC keeps its two authentication fields. Availability describes the server configuration. It never reveals whether an individual user has saved a key.

### Account and direct DeepSeek search

With account search enabled, signed-in users can open `/console?section=services` to save, replace or remove a DeepSeek search key. The console shows the last four characters, update time and last use. Saving checks the format without making a paid search.

The [desktop search route](../../apps/api/src/routes/desktop.ts) uses a verified desktop bearer session. It rejects cookies. The [API search client](../../packages/rpc/src/server/web-search.ts) sends the query, result count and optional original question to DeepSeek. The [direct desktop client](../../internal/host/deepseek_search.go) sends a query and count without a separate original question. A generated query can itself contain private information.

| Situation                                                   | Result                                                                                                          |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Signed in, account key available                            | The API uses the encrypted account credential.                                                                  |
| No account key, API responds with `409 NOT_CONFIGURED`      | An eligible official DeepSeek connection may use its model key directly. Other connections need an account key. |
| Local profile with an eligible official DeepSeek connection | The host checks the public capability before using the local model key directly.                                |
| Authentication error, timeout, rate limit or service error  | The host stops that lookup without an automatic second request using the model key.                             |

`WEB_SEARCH_ENABLED=false` on the API disables account credential access and account search across REST, RPC and desktop routes. A valid desktop session receives 503 for these disabled routes. Saved keys remain encrypted and the persistent API still requires `CREDENTIALS_KEY`.

Before each lookup from a local profile, the desktop makes an anonymous `GET /api/capabilities` request. It sends neither the query nor a credential. Only `webSearch: true` permits the direct request. If the API is disabled, unavailable or unreachable from the desktop, guest search stops. Ordinary chat does not require this check.

Setting `WEB_SEARCH_ENABLED=false` in the desktop process also disables local search and account key management. Setting it to true cannot override the API. Turn off **DeepSeek web search** on a model connection to disable both routes for that connection. See [desktop search limits](../desktop/agent-runtime.md#deepseek-web-search).

### Checking versions

Web, Docs and Relay expose `GET /version`. The API exposes `GET /api/version`. Each response contains an opaque identifier derived from the deployment ID, commit or bundled build ID when available. Without an identifier the value is `null`. Web and Docs check their own site on load, every minute while visible, on return and on reconnect. Choosing **Later** dismisses that version for the current page. Refreshing is always manual.

## Device sign-in, preference sync and OpenAPI

Use the same [public `APP_URL`](../desktop/releases.md#development-and-rust) for the packaged desktop sign-in site and the API. Browser mutations require the configured web origin. [Desktop access](../../apps/api/src/desktop.ts) is restricted by origin, method and route. Device approval stays in the browser.

The [device flow](../../packages/auth/src/server.ts) accepts the `kipivo-desktop` client. Codes expire after ten minutes and approved codes can be redeemed once for an independent session. Keep device codes, tokens, cookies, authorization headers and request bodies out of proxy logs.

The web console and desktop sync six fields in `user_preferences` via `/api/rpc/*`, `/api/v1/preferences` and `/api/desktop/preferences`. These are `locale`, `theme`, `send_key`, `expand_tools`, `terminal_font_size` and `custom_instructions`. Keep secrets out of custom instructions because they sync to the account and can reach the model.

Account search credentials live in `provider_credentials` as encrypted ciphertext. Preference sync excludes machine-specific settings, model profiles and chat history.

The API exposes the oRPC v2 contract over both browser RPC (`/api/rpc/*`) and OpenAPI 3.1 REST endpoints (`/api/v1/*`, schema at `/api/openapi.json`). The web app also serves `/llms.txt` and `/llms-full.txt` (with `/llm.txt` redirecting to `/llms.txt`) for machine-readable product and API discovery.

## Optional OAuth, account linking and email flows

`bun run dev:api` and `bun run dev:web` use the [development settings order](#check-service-settings). Restart the API after changing these settings. Playwright disables OAuth and email and uses local proxy settings even when your shell or `.env` enables integrations.

- For GitHub and Google OAuth, set `GITHUB_CLIENT_ID` with `GITHUB_CLIENT_SECRET`, or `GOOGLE_CLIENT_ID` with `GOOGLE_CLIENT_SECRET`, in the API environment. Register `<APP_URL>/api/auth/callback/github` or `<APP_URL>/api/auth/callback/google` with each provider. OAuth tokens are encrypted at rest with `BETTER_AUTH_SECRET`. Same-email account linking is enabled for trusted providers, and users must keep at least one connected sign-in method.
- For email verification, password reset and magic links, configure either `RESEND_API_KEY` with `AUTH_EMAIL_FROM`, or `AUTH_EMAIL_WEBHOOK_URL` (HTTPS in production, loopback HTTP allowed locally) with an optional `AUTH_EMAIL_WEBHOOK_SECRET`. When configured, the API sends verification emails on sign-up, supports password reset via `/reset-password`, and enables hashed single-use magic-link sign-in. Never log reset, verification or magic-link URLs.
- Signed-in users can update their name, change or set a password, connect or disconnect OAuth providers, and list or revoke active browser and desktop sessions from the web app without exposing raw session tokens to the browser.

## Client addresses and rate limits

The web server uses the address of the incoming connection by default. It replaces the `X-Real-IP` header when it forwards a request. The API checks the address of its own peer before passing a single address to [Better Auth](https://better-auth.com/docs/concepts/rate-limit). A direct request uses its connection address. An unknown connection never inherits an address from the request headers.

- Leave `WEB_TRUSTED_PROXY_IPS` unset when clients connect directly. Behind a reverse proxy, set it to the exact IP addresses of the proxies that connect to the web server. Configure each proxy to overwrite `X-Real-IP` with one verified client address on every request.
- `API_TRUSTED_PROXY_IPS` defaults to `127.0.0.1,::1` for the local web server. For a separate web host, replace this list with its private source addresses. Restrict API access to those hosts.
- Both lists take comma-separated IPv4 or IPv6 addresses or non-zero CIDR subnets (for example, `fd12::/16` for a private network). Set either variable to `none` to disable trust on that hop. Blank values use the defaults. Wildcards and `/0` subnets are rejected. A missing or malformed forwarded address falls back to the connection address.

Verify that sessions from different clients have distinct addresses after deployment. When a proxy address appears for every client, check both lists and the header set by the edge proxy before changing any rate limits.
