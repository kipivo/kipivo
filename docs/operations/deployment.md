# Deployment Guide (`apps/web` & `apps/api`)

Both `apps/web` (TanStack Start + Nitro v3 + Vite 8) and `apps/api` (Hono + oRPC + Nitro v3 + Vite 8) support three deployment targets from the exact same codebase via `NITRO_PRESET`:

| Target                   | `apps/web`                | `apps/api`                | Notes                                                                            |
| ------------------------ | ------------------------- | ------------------------- | -------------------------------------------------------------------------------- |
| **Docker / Self-Hosted** | `docker/Dockerfile.web`   | `docker/Dockerfile.api`   | Default `NITRO_PRESET=node-server`; full TCP Postgres + SSE relay out of the box |
| **Railway**              | `apps/web/railway.json`   | `apps/api/railway.json`   | Uses the multi-stage Dockerfiles + native Railway Postgres & dynamic `$PORT`     |
| **Cloudflare Workers**   | `apps/web/wrangler.jsonc` | `apps/api/wrangler.jsonc` | Built with `NITRO_PRESET=cloudflare-module`; see Workers notes below             |

---

## Environment configuration

Supply settings to each process through the shell or your hosting platform.
See the [API example](../../apps/api/.env.example) and [Web example](../../apps/web/.env.example).
`@voidmix/env` validates the variables each service declares. Blank values use
defaults where available. Invalid ports, URLs and flags report the affected keys.

- Set `NITRO_PRESET` at build time. The default is `node-server`.
- Web reads `API_UPSTREAM_URL` on the server for both `/api` and `/rpc`.
  It defaults to `http://127.0.0.1:3001` locally and `http://api:3001` in Compose.
  Keep API credentials out of `VITE_*` variables, which are visible to browsers.
- Set `APP_WEB_ORIGIN` to the public Web origin and `AUTH_BASE_URL` to the public
  auth endpoint origin. Compose defaults both to `http://localhost:3000` so
  browser callbacks go through Web. Use HTTPS and `COOKIE_SECURE=true` in production.
- The API requires a secret of at least 32 characters in production and rejects
  `ALLOW_DEV_TOKEN_PREVIEW=true`. Use `true` or `false` for flags.
- With `DATABASE_URL` set, migrations run at startup when `AUTO_MIGRATE` is unset
  or `true`. A blank value or `false` disables them. Both migration flags accept
  only the lowercase literals `true` and `false` for nonblank values.
  Leave `RESET_CANARY_SCHEMA` unset or `false`. Setting it to `true` drops the
  existing schemas before automatic migration.

## 1. Docker & Docker Compose

```bash
export AUTH_SECRET="$(openssl rand -hex 32)"
# Start Postgres 17 + API (3001) + Web (3000)
docker compose up --build

# Run Drizzle Kit migrations against PostgreSQL
DATABASE_URL=postgres://kipivo:kipivo_dev_password@127.0.0.1:5432/kipivo \
  pnpm --filter @kipivo/db db:migrate
```

Individual production images:

```bash
docker build -f docker/Dockerfile.api -t kipivo-api:canary .
docker build -f docker/Dockerfile.web -t kipivo-web:canary .
```

---

## 2. Railway (Recommended for Full API + Postgres + SSE Relay)

In one Railway project connected to this monorepo:

1. **Add a PostgreSQL database** in Railway (exposes `DATABASE_URL`).
2. **Create `api` service**:
   - Root Directory: `/` (repo root so workspace packages resolve)
   - Config as Code path: `apps/api/railway.json`
   - Variables:
     - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
     - `ALLOWED_ORIGINS=https://kipivo.dev`
     - `COOKIE_SECURE=true`
     - `AUTH_SECRET` (at least 32 random characters, shared across replicas)
     - `AUTH_BASE_URL=https://<your-api-domain>` and `APP_WEB_ORIGIN=https://<your-web-domain>`
     - Register `/api/auth/callback/github` and `/api/auth/callback/google` on the public auth origin for configured providers.
   - Run controlled migrations as a pre-deploy / one-off command: `pnpm --filter @kipivo/db db:migrate`
3. **Create `web` service**:
   - Root Directory: `/`
   - Config as Code path: `apps/web/railway.json`
   - Variables:
     - `API_UPSTREAM_URL=https://<your-api-domain>`

Railway injects `PORT` automatically; Nitro's `node-server` binds `0.0.0.0:$PORT` with health checks on `/health` (`api`) and `/` (`web`).

---

## 3. Cloudflare Workers

Build Workers bundles with Nitro's `cloudflare-module` preset:

```bash
# Build & deploy apps/web
pnpm --filter web build:cf
pnpm --filter web exec wrangler deploy

# Build & deploy apps/api
pnpm --filter api build:cf
pnpm --filter api exec wrangler deploy
```

> **Important `apps/api` notes for Cloudflare Workers:**
>
> - **PostgreSQL**: Bind Cloudflare Hyperdrive in `apps/api/wrangler.jsonc` (or use an HTTP Postgres driver) so Workers can reach PostgreSQL reliably without raw long-lived TCP pools.
> - **Stateless Relay Fan-Out**: The current in-memory `StatelessRelayHub` works on a single Node process (Docker / Railway). When scaling `apps/api` across multiple Workers isolates, back `StatelessRelayHub` with a Cloudflare **Durable Object** per user/host routing key.
> - **Recommendation**: Deploy `apps/web` to Cloudflare Workers (or Railway) and `apps/api` to Railway / Docker initially until Durable Object relay fan-out is enabled.
