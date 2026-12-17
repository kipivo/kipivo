# 0027 — Build the desktop frontend as a plain TanStack Router SPA

**Proposed · 2026-12-18.** Extends [local-first desktop](0001-local-first.md) and [workspace access](0006-workspace-access.md).

## Context

The [desktop app](../../apps/desktop/vite.config.ts) currently uses `@tanstack/react-start` solely to prerender `/` and `/login` into `dist/client` through a temporary Vite preview server (`TSS_PRERENDERING`). No application source file under `apps/desktop/src/` imports `@tanstack/react-start` or `createServerFn`. In production, MyGo serves `dist/client` statically at `mygo://localhost/` without a persistent JavaScript server; Go owns native capabilities and local state, and `apps/api` serves HTTP endpoints separately. The desktop UI only needs file-based routing, typed route context, and client-side guards such as `beforeLoad` and `loader`.

## Proposed decision

- **Plain SPA with TanStack Router.** Replace `@tanstack/react-start` with a standard React + Vite SPA using `@tanstack/react-router` and `@tanstack/router-plugin/vite`. Keep file-based routes under `apps/desktop/src/routes/` and the generated `routeTree.gen.ts`.
- **Standard Vite entry.** Add `apps/desktop/index.html` (preserving the early theme bootstrap script to prevent a flash of the wrong theme) and `apps/desktop/src/main.tsx` to mount `RouterProvider`. Simplify [the root route](../../apps/desktop/src/routes/__root.tsx) by removing `shellComponent`, `HeadContent`, and `Scripts`. Build directly to `dist/client` so `dist/client/index.html` remains the single entry point, and remove the `TSS_PRERENDERING` port workaround in `apps/desktop/vite.config.ts`.
- **Client-only route guards.** Run `beforeLoad` and `loader` strictly in the browser or WebView so navigation guards (such as session checks and capability-based redirects) can safely inspect `window` or call the MyGo bridge without build-time SSR checks. Guards must still handle a missing native bridge in browser previews and avoid blocking offline first-frame paint indefinitely (render a lightweight pending state while checking). Authorization remains enforced in Go; a client route guard is strictly a UX boundary, never a security boundary.
- **Static sub-route fallback.** Confirm whether MyGo's static handler for `mygo://localhost/` falls back to `index.html` on direct navigation or reload of nested paths such as `/login`. If it does not, adopt `createHashHistory()` or add explicit SPA fallback before shipping.
- **Scope and docs.** Keep existing `dev:web` and `build:web` script names and the CI check for `apps/desktop/dist/client/index.html`. Update `AGENTS.md`, `$kipivo-desktop`, and this record's status when the migration lands.

## Alternatives and consequences

- **TanStack Start SPA mode (`spa: { enabled: true }`)** leaves `__root.tsx` mostly unchanged, but still runs a build-time prerender step to emit a root shell (typically `_shell.html`), retains `@tanstack/react-start` and the `TSS_PRERENDERING` workaround for unused server-function machinery, and still requires guarding build-time execution in `__root.tsx`.
- **Keeping TanStack Start prerendering** avoids a small migration now, at the cost of manually listing every static path in `vite.config.ts` and maintaining SSR/hydration constraints in a desktop-only client.

Adopting a plain SPA shrinks the frontend dependency graph, removes hydration/prerender workarounds, and guarantees `beforeLoad` executes solely on the client. Child routes are no longer prerendered to HTML at build time, so initial paint relies on `index.html`, the inline theme script, and a fast local bundle.

## Verification and revisit

Verify `bun run build:web` emits `apps/desktop/dist/client/index.html` and regenerates `routeTree.gen.ts` without `@tanstack/react-start` imports. Check `bun run dev:web`, Playwright browser preview tests, and a packaged local MyGo build (`bun run build`) for offline launch at `/`, direct navigation and reload of `/login`, theme initialization without flicker, and `beforeLoad` redirects both with and without the native bridge.

Revisit only if `apps/desktop` is ever served publicly on the web and requires crawler-visible HTML, SSR streaming, or a coupled JavaScript server runtime with `createServerFn`.
