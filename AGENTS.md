# Kipivo Next contributor guide

This guide applies to the entire Kipivo Next workspace. Before starting, use `git status -sb` and `git worktree list` to confirm the target checkout. Preserve existing changes. Next and Canary have separate commit histories, app identifiers, and data directories. Use `com.kipivo.desktop` for the Kipivo desktop bundle, local workspace root and Keychain service prefix. Do not overwrite the Canary installation or read or write its user data.

## Choosing a skill

Read the relevant skill in the Next checkout as needed. Paths are relative to the repository root.

- Use [`$kipivo-desktop`](./.agents/skills/kipivo-desktop/SKILL.md) for MyGo bindings, React UI, offline windows, and desktop packaging.
- Follow [`DESIGN.md`](./DESIGN.md) for all desktop and shared UI work (tokens, `@kipivo/ui` primitives, `@kipivo/ui/icons` Hugeicons, dialog layout, and anti-patterns).
- Use [`$kipivo-api`](./.agents/skills/kipivo-api/SKILL.md) for the Bun API, Better Auth, Drizzle schemas, and migrations.

Consult upstream skills as needed. Give the repository's technology choices and architectural boundaries priority.

- For React rendering, asynchronous requests, or bundle size, consult [`$vercel-react-best-practices`](./.agents/skills/vercel-react-best-practices/SKILL.md). Apply guidance relevant to React and TanStack Start, and preserve static prerendering for MyGo.
- For routing and hydration, prefer the docs bundled with the installed packages. Under `apps/desktop/node_modules/@tanstack/`, read `react-router/skills/react-router/SKILL.md` or `react-start/skills/react-start/SKILL.md` as appropriate.
- For PostgreSQL indexes, queries, and lock contention, consult [`$supabase-postgres-best-practices`](./.agents/skills/supabase-postgres-best-practices/SKILL.md). Keep the existing Voidmix Drizzle and PostgreSQL migration workflow.
- For workspace task dependencies, filtering, and caching, consult [`$turborepo`](./.agents/skills/turborepo/SKILL.md). Use `node_modules/turbo/docs/README.md` to locate documentation for the installed version.
- For Go idioms in `apps/desktop`, consult [`$golang-patterns`](./.agents/skills/golang-patterns/SKILL.md), and for deeper concurrency, error handling, security, or testing guidance consult [`$golang-concurrency`](./.agents/skills/golang-concurrency/SKILL.md), [`$golang-error-handling`](./.agents/skills/golang-error-handling/SKILL.md), [`$golang-security`](./.agents/skills/golang-security/SKILL.md), or [`$golang-testing`](./.agents/skills/golang-testing/SKILL.md). Keep MyGo bridge boundaries and local SQLite/Keychain security conventions from [`$kipivo-desktop`](./.agents/skills/kipivo-desktop/SKILL.md).

[skills-lock.json](./skills-lock.json) records upstream sources and versions. List project skills with `bunx skills list`. Restore missing skills with `bunx skills install --frozen-lockfile -a codex`. Keep upstream files intact and put project conventions in this guide or the project-owned skills.

During development, preview checks with `bun run agent:check --plan` and omit `--plan` to run them. Select `desktop` or `api` explicitly if the worktree contains unrelated changes. Automatic selection only sees pending changes. For changes already committed, choose the scope that matches the task. Run `bun run check` before handoff.

## Toolchain

- Run Bun commands from the repository root. On a fresh checkout, run `bun install --frozen-lockfile`. Use Bun to install and upgrade dependencies. Keep `bun.lock` as the only JavaScript lockfile.
- Give each application under `apps/` its directory name without an npm scope. Keep the `@kipivo/` scope for shared packages under `packages/`.
- The [root scripts](./package.json) use [Turborepo](./turbo.json) to coordinate workspace tasks. When adding tasks, check dependency order, cache inputs, and outputs. Keep caching disabled for development servers and locally signed builds.
- The root [go.mod](./go.mod) defines the single Go module shared by [internal/](./internal/), `apps/desktop`, and `apps/cli`. Run `go test ./...` and `go vet ./...` from the repository root; run `go tool mygo` inside `apps/desktop`. After changing Go dependencies, run `go mod tidy` from the repository root and review both `go.mod` and `go.sum`. Check the `mygo-runtime` version when upgrading MyGo.

## File naming

Use these conventions for source files in apps, packages, tools and end-to-end tests. Run `bun run lint:names` to check names locally. Both `bun run lint` and CI run the [same check](./tools/check-file-names.ts).

- Use kebab-case for directories, ordinary TypeScript modules, type files, scripts and stylesheets. Examples include `model-settings/`, `conversation-state.ts` and `theme.css`.
- Use kebab-case for React component files and PascalCase for component names. For example, export `AuthView` from `auth-view.tsx` and `AppLayout` from `app-layout.tsx`.
- Use camelCase starting with `use` for hooks, such as `useTheme.ts`. Use `index.ts` or `index.tsx` for a module's public exports.
- Keep the source basename and casing in tests, such as `auth-view.test.tsx`, `conversation-state.test.ts` or `useTheme.test.ts`. Keep `__tests__` directories and Playwright's `.spec.ts` suffix.
- Use snake_case for Go files, including platform and test suffixes such as `keychain_darwin.go` and `account_bridge_test.go`.
- Preserve TanStack Start's `src/router.tsx` and file routes under `src/routes/`. Keep generated `*.gen.ts`, Drizzle migrations and upstream skills under their existing naming conventions.

## Architecture and security

- Go code in `apps/desktop` owns the window, native capabilities, and local business logic. Expose specific operations through `mygo.Bind`. Validate frontend input and access permissions in Go. Keep arbitrary command execution and unrestricted file access out of the page.
- `apps/desktop/src` uses React, strict TypeScript, and TanStack Start file-based routing. Call Go through the generated client. Handle the absence of the native bridge in browser previews and during prerendering. Avoid accessing the window or calling native APIs at module load time.
- `packages/ui` owns reusable components and themes. Apps consume public exports from `@kipivo/ui`. Pass data and actions through props and callbacks so shared components remain independent of the desktop app and MyGo.
- The production window serves `dist/client` at `mygo://localhost/`. The home page must start offline, without a development port, persistent JavaScript service, or remote resources. When changing routes, check the [Vite prerender configuration](./apps/desktop/vite.config.ts). It currently prerenders only the home page explicitly.
- `apps/api` handles HTTP and the service lifecycle. `packages/auth` wraps Better Auth. `packages/db` owns the PostgreSQL schema and migrations. Frontend authentication code uses only `@kipivo/auth/client`. Keep database access, `@kipivo/auth/server`, and authentication secrets on the server. Preserve origin and CSRF checks.
- Keep secrets, tokens, full prompts, and user file contents out of logs, test snapshots, and build artifacts. Use temporary data for tests.

## Changes and verification

| Change                                    | Verification                                                                                                                                                                                                          |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Go service or binding                     | Format changed Go files with `gofmt` and add tests for behavior changes. After changing bindings, run `bun run generate` from the root and review `apps/desktop/src/mygo.gen.ts`.                                     |
| Page or route                             | Run `bun run build:web` to update `apps/desktop/src/routeTree.gen.ts`. Check the browser preview with `bun run dev:web` and native interactions with `bun run dev`. Run them separately because they share port 5173. |
| Desktop entry point, assets, or packaging | Run `bun run build`, stop the development server, and open the local build under `apps/desktop/build/`. Verify the home page and the affected native features.                                                        |

After changing the [database schema](./packages/db/src/schema.ts), run `bun run db:generate --name <name>`. Review and commit the SQL and snapshot together. Run `bun run db:migrate` only against an explicitly designated database. Update the [API integration tests](./apps/api/src/app.test.ts) when authentication behavior changes. Tests use PGlite by default. Use a dedicated `kipivo_test` database for PostgreSQL tests as described in [Continuous integration](./README.md#continuous-integration).

Regenerate both `.gen.ts` files with their respective tools and commit them with the source changes. Do not edit them by hand. Exclude `node_modules`, `.mygo`, `.turbo`, `dist`, and `build` directories from commits.

Before finishing, run `bun run check` from the repository root. It covers Oxlint, Oxfmt, agent tooling and skill metadata, migration history, TypeScript, authentication integration tests, Go tests, `go vet`, and the frontend and API builds. Report what passed, what failed, and what remains unverified. Use `bun run format` only when needed and check for unrelated changes.

## Commits and contribution discipline

Follow [`CONTRIBUTING.md`](./CONTRIBUTING.md), the [Commitlint configuration](./commitlint.config.mjs), and [commit conventions](./README.md#commit-conventions). Use `type(scope): subject` with an optional scope. Use lowercase types and kebab-case scopes. Keep the header within 100 characters. For example, `feat(desktop): add window shortcuts`.

- **Human accountability**: Never add AI tool or agent `Co-Authored-By` trailers (rejected by `tools/commitlint.ts`).
- **Evidence over speculation**: Ground bug fixes and refactors in concrete impact or failing tests; avoid unrelated drive-by rewrites.
- **Honest handoff**: Keep commits focused and always report what passed, what failed, and what remains unverified.

In a new worktree, `bun run hooks:install` enables the worktree's Lefthook `pre-commit` and `commit-msg` checks. Check existing hook settings first to preserve any custom hooks. Review the staging area before committing and include only changes relevant to the task.
