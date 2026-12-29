---
name: kipivo-workspace
description: Maintain Kipivo's Bun + Node workspace, TypeScript presets, Turborepo caches, Oxlint, Oxfmt, Lefthook, and GitHub Actions. Use when adding packages, upgrading dependencies, maintaining project skills, or diagnosing failed checks.
---

# Kipivo workspace

Start with the root [package.json](../../package.json), [bunfig.toml](../../bunfig.toml), and [ARCHITECTURE.md](../../ARCHITECTURE.md).

## Dependencies and workspace packages

- Follow the root `packageManager` and `engines` fields. The optional [mise.toml](../../mise.toml) pins Node, Bun and Go versions. Use the [workspace conventions](../../AGENTS.md#development-conventions) for package names, dependency specifiers and TypeScript imports.
- For a new workspace member, register allowed dependencies in [scripts/architecture-checks/run.ts](../../scripts/architecture-checks/run.ts) and cover both permitted and forbidden imports in [run.test.ts](../../scripts/architecture-checks/run.test.ts).
- After changing dependencies, run `bun install`, inspect `bun.lock`, and verify `bun install --frozen-lockfile`. Approved dependency skills linked by [dependency-skills.ts](../../scripts/workspace/dependency-skills.ts) stay local to the checkout.
- Edit [project skills](../../skills/) at the repository root. Follow the [discovery links](../../AGENTS.md#project-skills) and run `bun run cli check skills` after moving a skill or changing its metadata.
- Check the [shared presets](../../packages/tsconfig/) before adding a compiler override in one package.
- [vitest.config.ts](../../vitest.config.ts) creates one project per workspace package plus `scripts`. Use `bun run test --project <package-name>` for targeted runs. Keep Playwright browser tests under `tests/`.

## Internal workspace CLI (`bun run cli`)

- Workspace and desktop automation share lazy-loaded `citty` entry points in [scripts/cli.ts](../../scripts/cli.ts) and [apps/desktop/scripts/cli.ts](../../apps/desktop/scripts/cli.ts). Run `bun run cli -- --help` to list command groups (`check`, `db`, `browser`, `start`, `turbo`, `desktop`, `terminal`, `doctor`, `ci`, `clean`, `release`).
- Keep the `scripts/cli.ts` and `apps/desktop/scripts/cli.ts` handlers thin (metadata, args, delegation only) and put testable logic in `scripts/<domain>/*.ts` or `apps/desktop/scripts/lib/*.ts` with adjacent `*.test.ts` coverage. Keep `citty` out of `apps/*/src` and `packages/*`.
- Use erasable TypeScript, `import type` and relative `.js` specifiers. Use `bun --no-env-file path/to/script.ts` to execute a workspace script directly. Let each command select any environment files it needs. The [entry point tests](../../scripts/workspace/entrypoints.test.ts) exercise package commands with isolated inputs. `bun run typecheck` covers both package scripts and root tooling.
- Use `bun run cli doctor` to verify local toolchains, `bun run cli ci detect-desktop` to preview desktop CI triggers, and `bun run cli release bump-build --dry-run` to preview the next desktop build number.
- Run `bun run cli check docs` for links, heading targets, public MDX navigation and documented Bun scripts. It does not execute examples. Verify commands separately in disposable directories.
- Preview [build cleanup](../../README.md#clean-build-outputs) with `bun clean --dry-run`. The default includes Docs and the workspace's Rust `target/`. Use `--no-rust` to keep incremental builds or `--rust` to clean only that directory. Preserve `.publishing` backups.

## Build cache and hooks

- Keep API, web, docs, relay and database migrations on the pinned Bun runtime. Run Vite with `bun --bun` for Nitro services. Check [the Railway migration command](../../docs/services/database-and-api.md#railway-deployments) whenever a service image changes.
- Check [turbo.json](../../turbo.json) and [scripts/workspace/turbo.ts](../../scripts/workspace/turbo.ts) together. Include all inputs that change output, including assets outside the package. Keep the actual Node and Bun versions in the build key. Bun reports a compatibility version in `process.version`.
- Validate hooks with `bun x --no-install lefthook validate` and install them with `bun x --no-install lefthook install`. Pre-commit checks staged files. Pre-push runs `bun run check`.
- When changing scripts or workflows, review [lefthook.yml](../../lefthook.yml), [.github/workflows/ci.yml](../../.github/workflows/ci.yml), and [.github/workflows/release.yml](../../.github/workflows/release.yml) together. Use the [verification matrix](../../AGENTS.md#verification) for affected consumers.

Keep the public `APP_URL` variable scoped to the packaging step of the release workflow. For linker settings, signing and archive verification, follow [kipivo-desktop](../kipivo-desktop/SKILL.md).
