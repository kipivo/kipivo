# Deploy Kipivo on Railway

Railway provides HTTPS at the edge, while Kipivo's Web cookies, oRPC `/rpc`, SSE `/sse`, and Runner WebSocket `/ws/runner` expect a single public origin. Deploy one private `api` service, one private `web` service, and a thin Caddy `proxy` service as the sole public entrypoint.

> Railway can host the control plane for Fly Sandbox Computers. The local Docker Sandbox adapter requires a Docker host.

## 1. Services

Create one Railway project with 5 services:

| Service    | Source / Plugin                              | Public Domain       | Healthcheck        | Notes                                                                                        |
| ---------- | -------------------------------------------- | ------------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| `Postgres` | Railway PostgreSQL 17 plugin                 | No                  | Managed            | Provides `DATABASE_URL`                                                                      |
| `Redis`    | Railway Redis 7 plugin                       | No                  | Managed            | Provides `REDIS_URL`                                                                         |
| `api`      | Repo · Dockerfile `apps/api/Dockerfile`      | **No**              | `/readyz`          | Pre-deploy: `bun apps/api/src/db/migrate.ts`; mount a Volume at `/data` (unless using S3/R2) |
| `web`      | Repo · Dockerfile `apps/web/Dockerfile`      | **No**              | `/healthz`         | Listens on internal port `3001`                                                              |
| `proxy`    | Repo · Dockerfile `infra/railway/Dockerfile` | **Yes (only here)** | `/gateway-healthz` | Forwards control-plane paths to `api` and pages to `web`                                     |

Keep the repo root as the build context for `api`, `web`, and `proxy`.

### Upgrade from M20 to M21A

Schedule a short maintenance window for the API. Pause the old `api` before running the pre-deploy migration, then resume traffic on the M21A version after `/readyz` succeeds. The migration drops the global `workspaces.owner_id` unique constraint. The old API uses `ON CONFLICT (owner_id)` for first-time sign-ins, workspace listing for existing accounts, and OAuth consent. These requests can fail with PostgreSQL `42P10` if they reach the old API after the migration. Keep the old version out of traffic throughout the cutover.

## 2. Environment variables

### `api`

The API checks its configuration before opening database and Redis connections. The pre-deploy migration reads only `DATABASE_URL` and `NODE_ENV`. Validation errors identify invalid variable names.

- `NODE_ENV=production`
- `HOST=::` (binds the API to Railway’s IPv6 private network)
- `PORT=3000`
- `KIPIVO_STORAGE_DIR=/data`
- `DATABASE_URL=${{Postgres.DATABASE_URL}}`
- `REDIS_URL=${{Redis.REDIS_URL}}`
- `BETTER_AUTH_URL=https://<proxy-public-domain>`
- `KIPIVO_TRUST_PROXY=1` when `api` is private and reachable from the bundled Caddy gateway. The gateway copies Railway's `X-Real-IP` into the internal client-IP header.
- `KIPIVO_MAX_SESSIONS` defaults to `10`. `RESEND_API_KEY` and `KIPIVO_EMAIL_FROM` together enable password reset emails. Use a verified Resend sender.
- `BETTER_AUTH_SECRET=<openssl rand -hex 32>`
- `KIPIVO_CREDENTIALS_SECRET=<different openssl rand -hex 32>` — **back up permanently**; rotating or losing it makes stored BYOK/MCP credentials unreadable
- `KIPIVO_ALLOW_SIGNUP=1` (default). Set to `0` or `false` to close email sign-up while preserving existing logins.
- `KIPIVO_ALLOWED_EMAILS` (optional) comma-separated list of email addresses allowed to register, case-insensitive.
- Optional `GITHUB_CLIENT_ID=<GitHub OAuth App client ID>`
  and `GITHUB_CLIENT_SECRET=<GitHub OAuth App client secret>` enable GitHub login when both are set.
- Optional `TURNSTILE_SECRET_KEY` and `VITE_TURNSTILE_SITE_KEY` enable the human verification challenge on email sign-in and registration. The API exposes the public site key to the browser.
- Optional `KIPIVO_METRICS_TOKEN` enables Bearer-authenticated Prometheus scraping through the private API service. Public Caddy responds with 404 for the metrics path.
- Optional: `EXPO_ACCESS_TOKEN`, `KIPIVO_BOT_API_KEY`, `KIPIVO_BOT_BASE_URL`, `KIPIVO_BOT_MODEL`, `KIPIVO_BOT_INPUT_CENTS_PER_MILLION`, `KIPIVO_BOT_OUTPUT_CENTS_PER_MILLION`

### `web`

These values are read at server runtime, so updating the private API target does not require a browser asset rebuild.

- `KIPIVO_PUBLIC_URL=${{api.BETTER_AUTH_URL}}` sets the canonical URLs and sitemap origin.
- `KIPIVO_WEB_API_TARGET=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000` enables SSR session checks through the private network.
- `KIPIVO_ANDROID_APK_URL` optionally links to a public HTTPS APK download from the quick start guide.

- `NODE_ENV=production`
- `HOST=::`
- `PORT=3001`

### `proxy`

- `API_UPSTREAM=api.railway.internal:3000` (match your Railway service name if renamed)
- `WEB_UPSTREAM=web.railway.internal:3001` (match your Railway service name if renamed)
- Railway injects `PORT` automatically.
- Set the `proxy` service's Healthcheck Path to `/gateway-healthz` after the gateway image supports it. Caddy answers this endpoint directly. Public `/healthz` and `/readyz` still check the API.

## 3. Sign-in and verification

1. To enable optional GitHub sign-in, create an OAuth App with:
   - Homepage URL: `https://<proxy-public-domain>`
   - Authorization callback URL: `https://<proxy-public-domain>/api/auth/callback/github`
2. Deploy `Postgres` and `Redis`, then `api`, `web`, and `proxy`.
3. Verify:
   - `curl -fsS https://<proxy-public-domain>/gateway-healthz`
   - `curl -fsS https://<proxy-public-domain>/healthz`
   - `curl -fsS https://<proxy-public-domain>/readyz`
   - Open `https://<proxy-public-domain>` and sign in with email and a password of at least 12 characters. Email registration does not verify mailbox ownership or require SMTP. The signup allowlist filters addresses only.
   - Web uses a same-origin session cookie. Desktop and Mobile open `/desktop-sign-in` and `/mobile-sign-in` in the system browser, request consent, and exchange a one-time PKCE code after the app opens again.
   - Connect a local Runner via `kipivo login --api https://<proxy-public-domain>` (or set the control plane URL in Desktop's signed-out screen).
   - Set `EXPO_PUBLIC_API_URL=https://<proxy-public-domain>` when building Mobile.

### Optional hosted billing and Fly Sandbox

Set `KIPIVO_STRIPE_SECRET_KEY`, `KIPIVO_STRIPE_WEBHOOK_SECRET` and `KIPIVO_BILLING_CATALOG` together on the API. Leave all three unset for self-hosted operation without billing enforcement. Every API replica connected to the same database must use the same catalog. Apply the database migration before starting the new API.

Use this shape for the catalog. The numbers are an example for a test catalog. Replace them with the published limits and prices for the deployment.

```json
{
  "plans": {
    "free": {
      "maxBots": 2,
      "maxConcurrentRuns": 1,
      "monthlyMicrocents": 0,
      "maxFileBytes": 10485760,
      "sandboxMinutes": 0,
      "retentionDays": 30
    },
    "pro": {
      "maxBots": 10,
      "maxConcurrentRuns": 4,
      "monthlyMicrocents": 1000000000,
      "maxFileBytes": 10485760,
      "sandboxMinutes": 300,
      "retentionDays": 90
    },
    "team": {
      "maxBots": 50,
      "maxConcurrentRuns": 12,
      "monthlyMicrocents": 5000000000,
      "maxFileBytes": 10485760,
      "sandboxMinutes": 1200,
      "retentionDays": 365
    }
  },
  "prices": { "pro": "price_replace_pro", "team": "price_replace_team" },
  "packs": {
    "small": { "priceId": "price_replace_topup", "amountMinor": 1000, "microcents": 1000000000 }
  },
  "graceDays": 7,
  "sandboxMicrocentsPerSecond": 10000
}
```

Use recurring monthly USD Prices for the subscriptions and one-time USD Prices for the packs. Set up the Stripe Customer Portal for plan changes and cancellations. Register `/api/stripe/webhook` on the public HTTPS origin using Stripe API version `2024-10-28.acacia` with `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `charge.refunded`, and `customer.subscription.created/updated/deleted`. Credit amounts and sandbox rates use integer microcents. Load `model_pricing` with effective timestamps and per-million-token prices in cents before enabling hosted model traffic. Add new rows for price changes so in-flight calls keep their reservation price.

For Fly Sandbox, provision a dedicated Fly App on a private network isolated from the control plane, database, Redis and other internal services. Create an app-scoped Machines API token. Build the image from `infra/sandbox/Dockerfile` with the trusted ACP adapter installed, then set `SANDBOX_FLY_APP`, `SANDBOX_FLY_REGION`, `SANDBOX_FLY_IMAGE` (digest-pinned), `SANDBOX_FLY_TOKEN` and optionally `SANDBOX_FLY_VOLUME_GB`. Use an HTTPS `SANDBOX_CONTROL_PLANE_URL` that the guest can reach. Do not configure `SANDBOX_DOCKER_IMAGE` at the same time. The provider creates no public Fly services. Its metered watchdog stops the guest when its paid lease expires. The volume stays attached for subsequent runs unless the workspace is deleted.

### Operations and telemetry

Set `KIPIVO_OPS_ADMIN_EMAILS` on the control plane to a comma-separated list of verified account email addresses. The Web server uses its private `KIPIVO_WEB_API_TARGET` to authorize `/ops`. Apply the M23 migrations before starting the new API. Credit adjustments default to caps of 1,000,000,000 microcents per operation and 10,000,000,000 microcents per Workspace per UTC month. Override these independently with `KIPIVO_OPS_CREDITS_SINGLE_CAP` and `KIPIVO_OPS_CREDITS_MONTHLY_CAP`.

Set both `POSTHOG_API_KEY` and `POSTHOG_HOST` to enable PostHog. Set `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` to an HTTPS collector's full logs URL for optional OTLP output. Set `KIPIVO_SLO_WEBHOOK_URL` and optionally `KIPIVO_SLO_WEBHOOK_PROVIDER` (`generic`, `slack`, `feishu`, or `telegram`) for SLO alerts. Telegram also requires `KIPIVO_SLO_TELEGRAM_CHAT_ID`. Clients can opt into sending diagnostics from settings. Reports contain a version, platform, error kind and numeric frame locations. Keep the operator allowlist and destination configuration on the control plane.

After an account freeze, an active owner or maintainer can enroll replacement Runner credentials for affected devices. Re-enabling the account allows a fresh login.
