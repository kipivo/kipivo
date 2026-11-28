# Kipivo Web

Start PostgreSQL and Redis, then run the API and Vite in separate terminals from the repository root.

```sh
docker compose up -d --wait
bun install --frozen-lockfile
bun run db:migrate
BETTER_AUTH_URL=http://127.0.0.1:5173 KIPIVO_DEV_LOGIN=1 bun --filter @kipivo/api dev
VITE_KIPIVO_DEV_LOGIN=1 bun --filter @kipivo/web dev
```

Open `http://127.0.0.1:5173`. Vite proxies the API, CLI device flow, and runner WebSocket to port `3000`. Set `KIPIVO_WEB_API_TARGET` to override that private target. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` on the API to use GitHub with callback `/api/auth/callback/github` on the public origin.

For deployment, run `bun --filter @kipivo/web build` and serve `dist` with an `index.html` fallback. On that same public origin, proxy `/api/*`, `/device`, `/rpc/*`, `/sse`, and `/ws/runner` to the API. Preserve the browser `Origin`, keep SSE unbuffered, and enable WebSocket upgrades on `/ws/runner`. Set `BETTER_AUTH_URL` to the public HTTPS origin.

With PostgreSQL and Redis running, install Chromium with `bun x playwright install chromium` and run `bun run test:e2e`. The fixture creates its own database and temporary Git repository and uses port `4173`.
