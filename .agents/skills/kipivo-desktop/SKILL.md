---
name: kipivo-desktop
description: Develop or troubleshoot Kipivo Next's MyGo windows, Go bindings, React UI, TanStack Start routes, and macOS packaging. Use for differences between native and browser behavior, blank screens offline, or shared theme issues.
---

# Kipivo Next desktop development

Paths are relative to the repository root. Choose the relevant entry point, reproduce the issue, and use `bun run agent:check desktop` during development.

## Native capabilities

Use `Desktop.Info` in `apps/desktop/main.go` and its tests in `apps/desktop/main_test.go` as a minimal example. The page can call exported methods on a bound service. Check permissions, path boundaries, and arguments in Go. Register new services with `mygo.Bind`.

1. In `apps/desktop`, run `go test ./... -run <test-name>` to test the behavior in isolation.
2. After changing a signature or return type, run `bun run generate` from the repository root. Check the generated method names and JSON fields in `apps/desktop/src/mygo.gen.ts` before updating callers.
3. Follow the `DesktopVersion` example in `apps/desktop/src/routes/index.tsx`. Check `isMyGo()` on the client before calling the bridge. Handle loading, failure, and component unmounting. Provide a fallback for browser previews.

## Pages and offline startup

- Pages live in `apps/desktop/src/routes`. See `__root.tsx` in that directory for the document shell and stylesheet entry point. Export shared components from `packages/ui/src/index.tsx` and define the shared Tailwind CSS theme in `packages/ui/src/theme.css`.
- When adding a route that users can open directly, check `prerender.pages` in `apps/desktop/vite.config.ts`. Run `bun run build:web` and verify the generated route tree and the corresponding HTML, scripts, styles, and assets in `apps/desktop/dist/client`.
- If the browser works but the native window is blank, compare `frontendDist` in `apps/desktop/mygo.json` with the Go window URL and the packaged files. Look for browser or bridge access during module initialization and dependencies on a development server.
- `bun run dev:web` and `bun run dev` share a port. For packaging changes, run `bun run build`, stop the development server, and launch the Next app directly from `apps/desktop/build/`. Report results separately for the browser preview, native development window, and offline build.
