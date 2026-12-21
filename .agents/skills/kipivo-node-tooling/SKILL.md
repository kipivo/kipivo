---
name: kipivo-node-tooling
description: Maintain Kipivo's pnpm workspace, TypeScript presets, Turborepo caches, Oxlint, Oxfmt, Lefthook, and GitHub Actions. Use when adding packages, upgrading dependencies, or diagnosing failed checks.
---

# Kipivo Node.js tooling

Start with the root [package.json](../../../package.json), [pnpm-workspace.yaml](../../../pnpm-workspace.yaml), and [architecture boundaries](../../../ARCHITECTURE.md). Choose the steps that apply to the change.

## Dependencies and workspace packages

- Follow the root `packageManager` and `engines` fields. The optional [mise configuration](../../../mise.toml) pins tools for local development. Keep runtime versions in the default catalog, development tools in `catalogs.dev`, and workspace dependencies on `workspace:*`.
- Give each new app or package a distinct responsibility. Use unscoped names for apps and `@kipivo/<directory-name>` for shared packages. Register allowed dependencies in the [architecture checks](../../../scripts/architecture-checks/run.mjs) and test both permitted and forbidden imports.
- After changing dependencies, run `pnpm install`, inspect the lockfile, and run `pnpm peers check` and `pnpm install --frozen-lockfile`. Review package skills and lifecycle scripts independently. Dependency skills installed by pnpm are local to the checkout.
- Select a [shared TypeScript preset](../../../packages/tsconfig) through the development dependency `@kipivo/tsconfig`. The CLI executes TypeScript directly. Preserve `erasableSyntaxOnly` and explicit extensions on relative imports.
- The [Vitest configuration](../../../vitest.config.ts) creates a project for each workspace package and one for root scripts. Declare `vitest` in the package's development dependencies with `catalog:dev`. Use `pnpm test --project <package-name>` for a single run or `pnpm test:watch --project <package-name>` during development. Keep Playwright tests under `tests/`.

## Build cache

- Check [turbo.json](../../../turbo.json) and [the workspace wrapper](../../../scripts/workspace/turbo.mjs) together. Include all inputs that change output, including assets outside the package. Make sure a change to a shared dependency invalidates the consuming build.
- Use `TURBO_CACHE_DIR` to isolate a cache during diagnosis. Compare a cold build, a repeat build, and a run after changing one input. Check that the restored artifact actually starts. Keep runtime credentials, live tests, and native installers out of the shared cache.
- For native cache misses, check `sccache --show-stats`, the selected Rust toolchain, and [the desktop wrapper](../../../apps/desktop/scripts/desktop.mjs). Keep Cargo target directories local to each checkout.

## Troubleshooting failed checks

- Rerun the failing subcommand first. Use `pnpm exec oxlint <path>` and `pnpm exec oxfmt --check <path>` to isolate issues. Prefer fixes scoped to the affected files because `pnpm fix` can modify the entire workspace.
- For boundary violations, inspect manifests, type imports, re-exports, and dynamic imports. Move code to the package that owns it or inject an interface. Keep the dependency matrix aligned with the intended architecture.
- If hooks do not run, check `git config --get core.hooksPath`, the `CI` environment variable, and whether pnpm allows Lefthook's install script. Validate the configuration with `pnpm exec lefthook validate`. Restore hooks with `pnpm exec lefthook install` if needed. Run `pnpm exec lefthook run pre-commit` to check staged files.
- When changing scripts, review [Lefthook](../../../lefthook.yml) and [CI](../../../.github/workflows/ci.yml) together. Run `pnpm check` from the repository root. For CLI changes, also run `pnpm dev Ada`.
