# Contributing to Kipivo

## Branch and scope

- Develop on `canary`. Until the project merges into `main`, treat it as pre-release. You can change internal APIs and unreleased data structures directly. Add compatibility layers for older repositories only when a migration requires them.
- Read the [architecture boundaries](./ARCHITECTURE.md) before adding a package. Create only the packages the current feature needs. Extract a shared package when it has two real consumers or isolates a dependency.
- When a contract changes across packages, update its callers, tests, and architecture documentation together. Keep secrets, tokens, full prompts, and user source files out of logs, snapshots, and build artifacts.

## Development conventions

- Write all repository documentation in English, including guides, architecture decisions, and project skills.
- Use the pnpm version pinned in the root `package.json`. Include `pnpm-lock.yaml` with dependency changes. Use `workspace:*` for internal packages, `catalog:` for runtime dependencies, and `catalog:dev` for development tools. Keep the root `Cargo.lock` in sync with native dependencies.
- Name applications in `apps/<name>` after their directory. Name shared packages in `packages/<name>` as `@kipivo/<name>`. Use public package entry points. Applications must not import one another.
- Extend the appropriate `@kipivo/tsconfig` preset. Use strict TypeScript and `import type` for types. Use `.js` in relative imports and re-exports of `.ts` and `.tsx` modules, including dynamic imports. Keep the actual extensions of scripts and assets. Production functions in CLI, Core, Storage, and Daemon take at most three parameters. Group related updates or similar identifiers in a typed input object with named fields.
- Keep package commands short. Put app-specific automation in `apps/<name>/scripts/` and shared automation in the root `scripts/` directory. Use `.mjs` files and place tests next to the scripts they cover.
- Use explicit imports from `vitest` and place `*.test.ts` or `*.test.tsx` files next to the code they test. Keep script tests alongside their scripts as `*.test.mjs`. Cover observable behavior with isolated data. Extend the [boundary tests](./scripts/architecture-checks/run.test.mjs) when changing architecture rules.

## Application boundaries

- Share reusable views and theme tokens through `@kipivo/ui`. Pass data and actions as props. Use kebab-case for React component files and PascalCase for components. Preserve TanStack Start's route filenames and regenerate `routeTree.gen.ts` with `pnpm --filter web generate`.
- Keep native permissions in the Tauri host. Validate arguments in Rust and expose narrow IPC commands. Keep subprocess handling in `crates/agent`. Use synthetic events or disposable workspaces for tests. A browser preview has no native agent.
- The web app uses `@kipivo/auth/client` and `@kipivo/contract/api`. Authentication policy and Drizzle access stay on the server. Preserve session verification, origin checks, and CSRF protection. Review migration SQL and snapshots together. Apply migrations only to an explicitly selected database.

## Development workflow

- During development, run only the checks and tests that cover the changed code and its affected consumers. Use `pnpm test --project <package-name>` to focus on one package.
- For Linux verification, reuse a persistent pnpm store or Docker cache volume when available. Install dependencies from the lockfile on the target platform to avoid archiving and transferring the host's `node_modules`.
- If a check slows down unexpectedly or times out, inspect system load, memory pressure, disk activity, and competing processes before retrying. Rerun the affected command first.
- Once the change is ready, run the [required checks](#verification) together. Keep Git hooks enabled and count checks they complete on the same revision toward final verification.
- Build installers and distribution archives at the end of verification. Build earlier only when testing packaging itself, and reuse verified artifacts while their inputs remain unchanged.

## Verification

Before handing off changes, run `pnpm check` from the repository root. It covers lint, formatting, architecture, skills, migration history, TypeScript, tests, and JavaScript builds. A single `pnpm check:all` covers both `pnpm check` and `pnpm check:desktop`, including Rust formatting, Clippy, and tests.

| Change                  | Additional verification                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CLI                     | Run `pnpm dev Ada`.                                                                                                                                                                              |
| API, auth, or database  | Run `pnpm --filter api test` and verify relevant requests against a disposable database.                                                                                                         |
| Web or shared UI        | Run `pnpm test:e2e`. Walk the changed flow in a browser, including keyboard navigation and a narrow viewport. Check shared views in the desktop app too.                                         |
| Desktop or native crate | Run `pnpm check:desktop` and exercise the operation in `pnpm dev:desktop`. For startup and packaging changes, run `pnpm build:desktop` and open the bundle with the development servers stopped. |

Report what passed and explain the impact of anything left unverified.

## Project skills

- Use [kipivo-node-tooling](./.agents/skills/kipivo-node-tooling/SKILL.md) for pnpm, TypeScript, Lefthook, CI, and troubleshooting failed checks.
- Use [kipivo-desktop](./.agents/skills/kipivo-desktop/SKILL.md) for Tauri, local agents, and packaging.
- Use [kipivo-web](./.agents/skills/kipivo-web/SKILL.md) for routes, browser sessions, and shared React views.
- Use [kipivo-i18n](./.agents/skills/kipivo-i18n/SKILL.md) for translations, locale preferences, and server-rendered language selection.
- Use [kipivo-api](./.agents/skills/kipivo-api/SKILL.md) for Hono, oRPC, Better Auth, and database work.
- Consult the pinned [oRPC](./.agents/skills/orpc/SKILL.md), [contract design](./.agents/skills/orpc-contract/SKILL.md), [Turborepo](./.agents/skills/turborepo/SKILL.md), [React](./.agents/skills/vercel-react-best-practices/SKILL.md), and [PostgreSQL](./.agents/skills/supabase-postgres-best-practices/SKILL.md) references as needed. Apply framework-specific guidance only where that framework is in use.
- Use [find-skills](./.agents/skills/find-skills/SKILL.md) to discover external skills. Treat installation as a separate action and respect the user's requested installation scope.
- Keep shared skill sources in `.agents/skills/` and relative symlinks in `.claude/skills/` and `.cursor/skills`. Pin vendored skills in `skills-lock.json` and track project-authored skills directly in Git. pnpm installs additional skills from approved dependencies. Keep those generated links local. Run `pnpm check:skills` after changes.
