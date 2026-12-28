---
name: kipivo-web
description: Work on Kipivo's TanStack Start web app, routes, account views, same-origin API forwarding, and shared Voidmix React UI. Use for hydration, browser sessions, themes, web translations and server locale selection.
---

# Kipivo web

## Routes and rendering

- Start both services with `bun run dev:web`. Keep route definitions under `apps/web/src/routes` and router creation in `apps/web/src/router.tsx`. After moving routes, run `bun run --filter web generate`. Treat `src/routeTree.gen.ts` as generated output.
- Keep request data scoped to each server render. Access browser storage and media queries only on the client. Check a hard reload for hydration failures before testing client-side navigation.
- Reuse [shared UI exports](../../packages/ui/src/index.tsx) and [theme tokens](../../packages/ui/src/theme.css). Check the web consumers of shared components. MyGo uses its own [WebView](../../apps/desktop/src/) and styles. Use the public `@kipivo/ui/vite` entry in Vite configuration.
- For language changes, read [web localization](./references/i18n.md) to check translations, ICU placeholders and request-scoped locale selection.

## Accounts and sessions

- Use `@kipivo/auth/client` for sign-up, sign-in, and sign-out. Read the current viewer with `createRpcClient()` from `@kipivo/rpc/client`. Import API types from `@kipivo/contract/api`. Distinguish a signed-out response from a failed request.
- Keep browser requests on the same origin under `/api`. The [server-side proxy](../../apps/web/src/server/api-proxy.server.ts) uses `API_URL`. Local `APP_URL` and `API_URL` control the web and API listeners, defaulting to ports 3100 and 3101. Preserve request method, body, origin, cookies, and independent `Set-Cookie` headers. Avoid forwarding client-provided host overrides or exposing server configuration to the browser.
- For a session problem, trace the sign-in response, next RPC request, and sign-out in order. Check cookie attributes and the configured origin without copying cookie values or credentials into issue reports.

For [console](../../apps/web/src/routes/console.tsx) changes, check the section and account tab after a reload. Keep device approval separate from sign-in. Follow [kipivo-api](../kipivo-api/SKILL.md) for server policy.

## Check the visible result

Run `bun run --filter web build` and the relevant `bun run test:e2e` cases. Walk the changed flow at a narrow viewport and a desktop size, with keyboard and pointer input. Check focus, field errors, request progress, and recovery when the API is unavailable. For auth changes, reload after sign-in and after sign-out.
