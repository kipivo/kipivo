# Builds, caches and CI

## Local caches

The workspace uses shared caches for repeatable builds. Each checkout still owns its working files, local environment and database. Use shared caches only with trusted source trees.

| Layer      | Scope and location                                                                                | Controls                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| pnpm       | Content-addressed store on the local machine. Run `pnpm store path` to see it.                    | The root manifest pins pnpm and the lockfile records the dependency graph.                                   |
| Turbo      | App builds, type checks and the generated web route tree.                                         | Set `TURBO_CACHE_DIR` to choose another directory. Run `pnpm build --force` to rebuild.                      |
| Rust       | sccache compiler outputs shared across checkouts. Cargo keeps its normal registry and Git caches. | Run `sccache --show-stats`. Set `SCCACHE_DIR` before starting the cache server to change local storage.      |
| Playwright | The browser installed by `pnpm test:browser:install` lives in `.cache/playwright`.                | Use `PLAYWRIGHT_BROWSERS_PATH` for an existing cache or `PLAYWRIGHT_CHANNEL=chrome` for an installed Chrome. |

The [Turbo wrapper](../scripts/workspace/turbo.mjs) uses `$XDG_CACHE_HOME/kipivo/turbo` when configured. Otherwise it uses `~/Library/Caches/kipivo/turbo` on macOS, `%LOCALAPPDATA%\kipivo\turbo` on Windows, or `~/.cache/kipivo/turbo` on Linux. CI defaults to `.turbo/cache`. The task hash includes the operating system, CPU architecture, Node.js version, shared TypeScript configuration and package inputs. The [task graph](../turbo.json) also tracks shared packages, brand assets and route definitions.

The [desktop wrapper](../apps/desktop/scripts/desktop.mjs) uses sccache when installed and respects explicit Rust compiler wrapper settings. With sccache, `pnpm dev:desktop` defaults to `CARGO_INCREMENTAL=1` and `SCCACHE_ALLOW_INCREMENTAL=1`. Cargo reuses incremental work for local crates while sccache handles cacheable dependencies. Checks and installer builds default to `CARGO_INCREMENTAL=0`. Explicit environment settings take precedence. [`SCCACHE_BASEDIRS`](https://github.com/mozilla/sccache/blob/main/docs/Configuration.md) defaults to the checkout root so paths can match across worktrees. [Dev and Prod installers](./desktop.md#desktop-environments) use separate target directories in each checkout. Native installers and live test results are never restored from the Turbo cache.

`pnpm check:desktop` uses Turbo to reuse successful native checks on the same platform and Rust toolchain. The cache key covers the Cargo workspace, Tauri configuration, icons, IPC contract, generated bindings and check scripts. Turbo caches the check logs only. Run `pnpm check:desktop --force` to repeat the checks.

## Run Vitest

`pnpm test` runs the [Vitest projects](../vitest.config.ts) once in Node.js. Workers start with `NODE_ENV=test` even when the parent shell uses production settings. Each workspace project uses its package name. Vitest discovers `src/**/*.test.ts`, `src/**/*.test.tsx` and `scripts/**/*.test.mjs` in each package. The `scripts` project owns tests under the root `scripts/` directory. Playwright and native Rust tests have separate commands.

- `pnpm --filter desktop test` and `pnpm test --project desktop` run the same tests.
- `pnpm test:watch --project @kipivo/client` reruns affected client tests as files change.
- `pnpm test:watch --project api` reruns the selected tests that use the database fixture when you add, edit or remove a Drizzle migration SQL file.
- `pnpm test apps/api/src/device.test.ts -t "the shipped desktop client"` runs one case against an isolated PGlite database. The [database fixture](../apps/api/src/test-support/database.ts) closes the instance after each test.
- `pnpm test:coverage` prints V8 coverage and writes `coverage/vitest/coverage-summary.json`. It includes application, package and script sources, even files that no test imported. It excludes tests, test helpers, declarations and generated bindings.
- `pnpm test:coverage --project desktop` limits both tests and coverage to the desktop package. Use `--project scripts` to check root automation alone.

## Verify a checkout

Run `pnpm install --frozen-lockfile`, then `pnpm check`. Run `pnpm check:all` on a machine with the [desktop prerequisites](./desktop.md). Run `pnpm build` twice to see Turbo reuse outputs. An edit to `packages/ui/src/theme.css` should invalidate web and desktop builds while preserving the API build.

Before archiving a build from a checkout that has switched revisions, run `pnpm build --force`. Restoring cached output over an existing directory can leave unreferenced files from an earlier build.

`pnpm test:browser:install` installs the Chromium headless shell. By default `pnpm test:e2e` starts fresh development servers on loopback ports 4310, 4311 and 1420, generates an ephemeral authentication secret and uses an isolated PGlite database. Existing listeners are never reused. Browser tests use test accounts and mock native IPC. They make no live Codex calls.

To test the production outputs, first run `pnpm build` and apply migrations to a disposable PostgreSQL database with `pnpm db:migrate`. Set `KIPIVO_E2E_DATABASE_URL` to that database URL when running `pnpm test:e2e`. This mode writes test accounts to the supplied database. Keep it separate from development and production data.

## GitHub Actions

- [CI](../.github/workflows/ci.yml) runs the workspace checks. Its browser job runs the built servers against a disposable PostgreSQL 17 service, migrates the database, and checks the account and desktop flows in Chromium.
- [Desktop](../.github/workflows/desktop.yml) checks Rust and IPC bindings on Windows for relevant pull requests and all pushes to `canary` and `main`. Manual runs check `windows` (default), `macos`, `linux` or `all`. To create installers after the checks pass, select **Build and upload installers** and choose `dev` or `prod`. Download `Kipivo-<environment>-<os>-<arch>` from the run for seven days. GitHub-hosted runners cache Cargo downloads and use the GitHub Actions backend for sccache.
- Both workflows use the [shared setup action](../.github/actions/setup-workspace/action.yml) for Node.js 24 and the pinned pnpm version. GitHub-hosted runners restore Turbo outputs by platform, Node version and dependency graph. Turbo verifies individual task hashes before reusing output.
- Both workflows can be dispatched manually. They have read-only repository permissions and require no model credentials, deployment keys or production database access. They do not publish releases.

For checks without packaging, Desktop uses Node 24's Corepack and installs only Turbo, desktop Vite, `@kipivo/agent`, `@kipivo/daemon` and their dependencies. These jobs build and embed both the agent and the background service, then test them with the build toolchain's Node.js executable. Only [installer builds](./desktop.md#package-and-verify) need the target Node.js archive. The CI workflow and Desktop packaging runs install the full workspace and use the pnpm store cache on GitHub-hosted runners.

Windows jobs for pushes and manual runs on `canary` and `main` use the custom runner label `win-ci-01`. Assign this label only to the Windows x64 build server. The service runs as a local administrator, so pull requests and manual runs on other refs use GitHub-hosted Windows runners. Keep Node.js 24, Git for Windows with Bash, PowerShell 7, Rustup, MSVC x64 build tools, the Windows SDK and WebView2 available to the service. Restart the idle service after changing its PATH.

On `win-ci-01`, the Desktop job keeps the pnpm store, Turbo outputs, Cargo downloads, Cargo targets and a 2 GB sccache under `$env:RUNNER_WORKSPACE\desktop-cache-v1` alongside the checkout. This avoids transferring cache archives to GitHub. Checkout still cleans the repository and pnpm installs from the frozen lockfile.

After checkout and before installing dependencies, [Windows cache maintenance](../scripts/workspace/windows-cache.mjs) checks free space on the runner workspace volume. With at least 12 GiB free it skips directory scans. Below that threshold it checks the other environment’s release target, Turbo, the current release target and the shared debug target in order. It removes a directory only if it exceeds 3 GiB, 256 MiB, 3 GiB or 5 GiB respectively. It checks free space after each removal and stops at 12 GiB.

Below 10 GiB the other environment’s release target is expendable regardless of size. If space remains below 10 GiB after checking targets, the job also checks the Cargo registry (1.5 GiB limit) and pnpm store (2 GiB limit). The job warns below 12 GiB and stops before installation if less than 8 GiB remains. Check the volume for other disk usage before retrying. The bounded sccache stays available for recompilation.

Keep secrets outside build inputs. Supply database and authentication settings at server startup as described in [database setup](./database.md). If you add frontend environment variables that change build output, declare their names in the appropriate Turbo task and treat those values as public.
