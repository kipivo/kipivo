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

## Routes and deployment

TanStack Start builds routes from `src/routes/`. `src/routes/(auth)/route.tsx` defines the sign-in layout, and `src/routes/(console)/console/route.tsx` defines the session gate for `/console` and `/console/workspaces/$workspaceId/...`. The public home is `/`. Signed-in visitors and successful sign-ins enter `/console`. Legacy workspace URLs redirect to the corresponding console URL. The group names do not appear in URLs. The Vite plugin updates the checked-in `src/routeTree.gen.ts` on dev and build. `/` opens the workspace picker after sign-in. The workspace routes cover projects, tasks, run history, and runners. `/sign-in` handles browser sign-in. `/desktop-sign-in` validates the Desktop PKCE search parameters and posts the authorization form to the API.

Run `bun --filter @kipivo/web build` to build the Nitro Bun server and its static assets into `.output`. Run `bun --filter @kipivo/web start` to serve that output. The server defaults to `HOST=0.0.0.0` and `PORT=3001`, and also supports `HOST=::` for Railway's private IPv6 network. `GET /healthz` checks the Web server. The same-origin gateway proxies `/api/*`, `/device`, `/rpc/*`, `/sse`, and `/ws/runner` to the API. Preserve the browser `Origin`, keep SSE unbuffered, and enable WebSocket upgrades on `/ws/runner`. Set `BETTER_AUTH_URL` to the public HTTPS origin.

With PostgreSQL and Redis running, install Chromium with `bun x playwright install chromium` and run `bun run test:e2e`. Each run creates its own database and temporary Git repository and selects an available local port.
