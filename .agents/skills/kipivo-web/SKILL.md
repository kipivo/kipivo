---
name: kipivo-web
description: Work on Kipivo's TanStack Start web app, routes, account views, same-origin API forwarding, and shared Voidmix React UI. Use when diagnosing hydration, browser session, theme, or routing problems.
---

# Kipivo web

## Routes and rendering

- Start both services with `pnpm dev:web`. Keep route definitions under `apps/web/src/routes` and router creation in `apps/web/src/router.tsx`. After moving routes, run `pnpm --filter web generate`. Treat `src/routeTree.gen.ts` as generated output.
- Keep request data scoped to each server render. Access browser storage and media queries only on the client. Check a hard reload for hydration failures before testing client-side navigation.
- Reuse [shared UI exports](../../../packages/ui/src/index.tsx) and [theme tokens](../../../packages/ui/src/theme.css). Check both the desktop preview and the web app when changing shared components. Use the public `@kipivo/ui/vite` entry in Vite configuration.

## Accounts and sessions

- Use `@kipivo/auth/client` for sign-up, sign-in, and sign-out. Read the current viewer through the typed `@kipivo/contract/api` client. Distinguish a signed-out response from a failed request.
- Keep browser requests on the same origin under `/api`. The [server-side proxy](../../../apps/web/src/server/api-proxy.server.ts) uses `API_UPSTREAM_URL`. The web app defaults to port 3100 and the API to 3101. Preserve request method, body, origin, cookies, and independent `Set-Cookie` headers. Avoid forwarding client-provided host overrides or exposing server configuration to the browser.
- For a session problem, trace the sign-in response, next RPC request, and sign-out in order. Check cookie attributes and the configured origin without copying cookie values or credentials into issue reports.

## Check the visible result

Run `pnpm build:web` and the relevant `pnpm test:e2e` cases. Walk the changed flow at a narrow viewport and a desktop size, with keyboard and pointer input. Check focus, field errors, request progress, and recovery when the API is unavailable. For auth changes, reload after sign-in and after sign-out.
