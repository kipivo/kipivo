# M16A: Repo-Wide `workbench` → `console` Rename & `/console` Path Standardization

> **Execution Order**: Wave 1 · #1 (immediately after M16, before the M16B layout redesign).
> **Prerequisites**: M16 is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), [DESIGN.md](../../DESIGN.md), and `apps/web/vite.config.ts` before starting.
>
> **Scope & Boundary Guardrails**:
>
> - This milestone is a **pure rename + URL entry standardization**: no database schema changes, no oRPC / Runner WS protocol contract changes, and no new business features.
> - **Update spec docs first, then code**: update all `workbench` / `(workbench)` / `/workspaces/...` references in [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), and [DESIGN.md](../../DESIGN.md) to `console` / `(console)` / `/console/workspaces/...`.
> - Strictly uphold the zero `@kipivo/blocks` / `@kipivo/client` import rule for public pages (`/` landing page, `(marketing)`, `(docs)`, `(auth)`), and update the `verifyPublicBundle()` regex in `apps/web/vite.config.ts` and `.oxlintrc.json` without weakening any build-time or static checks.
> - Preserve compatibility for existing bookmarks and push notification links: smoothly redirect legacy `/workspaces/$workspaceId` and its subpaths to `/console/workspaces/$workspaceId/...` instead of returning 404.
> - Keep `(console)` route files strictly 1-to-1 between Web and Desktop.

## 1. Goals

Before starting the M16B cross-platform layout redesign, unify all **user-facing copy, URL paths, TanStack Router route groups, shared package directories, and internal code symbols** across the repository from `workbench` to `console` in one clean sweep. This establishes a clear boundary ("public marketing/docs under `/` (`/en`, `/zh`), console under `/console`") and enables frictionless standalone extraction of the marketing site in the future.

## 2. Deliverables (Implementation Details)

### 2.1 User-Facing Copy & Internationalization (`packages/i18n`)

- Replace `Workbench` (and its Chinese equivalent) with `Console` (and its Chinese equivalent) across `packages/i18n/messages/en.json`, `packages/i18n/messages/zh.json`, and `packages/i18n/src/copy.ts`, updating corresponding message keys with zero dangling references.

### 2.2 Full Shared Package Directory & Symbol Rename (`packages/blocks`)

- Rename directories and files:
  - `packages/blocks/src/workbench/` → `packages/blocks/src/console/`
  - `packages/blocks/src/workbench.tsx` → `packages/blocks/src/console.tsx`
  - `packages/blocks/src/workbench.css` → `packages/blocks/src/console.css`
  - `packages/blocks/src/workbench-paths.ts` → `packages/blocks/src/console-paths.ts`
- Update exported symbols and CSS:
  - `workbenchPaths` → `consolePaths` (all paths prefixed with `/console`: entry `/console`, workspace `/console/workspaces/${workspaceId}` and child routes `bots` / `activity` / `projects` / `tasks` / `runs` / `settings` / `integrations` / `runners`);
  - `workbenchParams` → `consoleParams`, `workbenchSearch` → `consoleSearch`;
  - Rename `WorkbenchHost` / `WorkbenchLayout` / `WorkbenchContext` and related exported symbols to `ConsoleHost` / `ConsoleLayout` / `ConsoleContext`;
  - Update `packages/blocks/package.json`, `packages/blocks/src/index.ts`, and all internal references and tests (such as `review-artifacts.test.js`).

### 2.3 Web & Desktop Routing and URL Standardization (`apps/web` + `apps/desktop`)

- **URL and route group refactor**:
  - Rename both `apps/web/src/routes/(workbench)/` and `apps/desktop/src/routes/(workbench)/` to `(console)/`, mounting all console routes under `/console`:
    - Console entry: `/console` (previously `(workbench)/index.tsx` → `(console)/console/index.tsx`)
    - Workspace pages: `/console/workspaces/$workspaceId/...` (`bots`, `activity`, `projects`, `tasks`, `runs`, `runners`, `integrations`, `settings`, strictly 1-to-1 across Web and Desktop)
  - **Explicit Web root `/` semantics**:
    - Unauthenticated visits to `/` render the public landing page (`landing.tsx`); authenticated visits to `/` show a primary "Open Console `/console`" entry (or follow existing SSR preflight behavior to redirect/present the console entry while ensuring unauthenticated `/` never pulls `@kipivo/blocks` / `@kipivo/client`);
    - Successful sign-in and authenticated visits to `/sign-in` default to redirecting to `/console`.
  - **Legacy path compatibility redirects**:
    - Add compatibility redirect routes for `/workspaces/$workspaceId` and `/workspaces/$workspaceId/$` forwarding to `/console/workspaces/$workspaceId/...` (`308` or equivalent client-side `redirect`).
  - **Desktop root `/`**:
    - `apps/desktop` is a pure console desktop shell; opening `/` automatically redirects to `/console` (preserving Deep Link login and session gate behavior).
- **Rename host helper files**:
  - `apps/web/src/signed-in-workbench.tsx` → `apps/web/src/signed-in-console.tsx`
  - `apps/web/src/workbench-components.tsx` → `apps/web/src/console-components.tsx`
  - Regenerate `apps/web/src/routeTree.gen.ts` and `apps/desktop/src/routeTree.gen.ts`;
  - Update descriptions in `apps/desktop/src-tauri/capabilities/default.json` and imports in `apps/web/src/app.css` / `apps/desktop/src/app.css`.

### 2.4 Build Verification, Nitro Caching, SEO, Lint & E2E Alignment

- **`apps/web/vite.config.ts`**:
  - Add `"/console": noStore` and `"/console/**": noStore` to Nitro `routeRules` (keeping `"/workspaces/**": noStore`);
  - Update `verifyPublicBundle()` regexes for `publicModule` (`(workbench)` → `(console)`) and `routeSchemas` (`workbench-paths.ts` → `console-paths.ts`), asserting zero `@kipivo/blocks` / `@kipivo/client` leakage on public pages.
- **`apps/web/src/routes/robots[.]txt.ts`**: add `Disallow: /console/` (while keeping `Disallow: /workspaces/`).
- **`scripts/verify-client-css.ts`**, **`.oxlintrc.json`**, **`apps/web/test/build-output.test.ts`**, **`tests/e2e/golden.spec.ts`**: update route paths, regexes, and test assertions (only strengthen or keep equivalent coverage; never weaken assertions).
- **Documentation sync**: update [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), [DESIGN.md](../../DESIGN.md), `apps/web/README.md`, and `apps/desktop/README.md`.

## 3. Acceptance Criteria

1. **Zero-residue check**: outside of archived plans `plans/m0`–`m16`, no lingering `workbench` paths, imports, or exported symbols remain in active code or core spec docs (`git grep -i workbench apps/ packages/ scripts/ tests/ AGENTS.md ARCHITECTURE.md DESIGN.md` returns empty).
2. **Build and output verification**:
   - `apps/web` `verifyPublicBundle()` executes and passes;
   - `apps/web/test/build-output.test.ts` is completely green (covering `/console` `no-store`, `/robots.txt` containing `Disallow: /console/`, legacy `/workspaces/...` redirecting properly to `/console/workspaces/...`, and zero regression in public page caching and SEO metadata).
3. **Repo-wide gates**:
   - `bun run check` is green;
   - `bunx turbo run typecheck build` is green;
   - `bun run test:e2e` (Playwright golden path) is green;
   - `apps/mobile`: `bun --filter @kipivo/mobile typecheck`, `npx expo-doctor`, and Android Metro export pass;
   - `apps/desktop`: `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` pass.
