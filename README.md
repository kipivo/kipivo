# Kipivo

Kipivo is a work in progress. Its Tauri desktop app can ask a local Codex CLI about a project and continue the conversation. Its web app supports email and password accounts through a separate API. You can run either surface on its own.

## Get started

Use Node.js 22.22 or newer on the 22.x line, or Node.js 24+. The root [package manifest](./package.json) pins pnpm 12.30.1. If you use [mise](https://mise.jdx.dev/), run `mise install` to install the Node.js, Rust, and sccache versions in [mise.toml](./mise.toml). Install pnpm separately if your shell does not already provide it.

```sh
pnpm install --frozen-lockfile
pnpm dev:web
```

Open [the local web app](http://127.0.0.1:3100) and choose **Create account**. The command starts TanStack Start on port 3100 and the Nitro, Vite and Hono API on port 3101. Better Auth manages sessions. The browser uses the shared oRPC contract to read the current account.

With no database configuration, development uses in-memory PGlite. Restarting the API clears those accounts. To keep accounts, stop the development servers, run `pnpm db:setup` with Docker running, then start `pnpm dev:web` again. See [database setup](./docs/database.md) for external PostgreSQL, migrations and worktree-specific ports.

## Chat with a local coding agent

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform and a current [Codex CLI](https://developers.openai.com/codex/cli/). Use `codex login` if you have not already authenticated. Building the app and trying its controls require no Codex account.

```sh
pnpm dev:desktop
```

Choose a folder and ask a question, or paste code without opening a project. Press **Enter** to send, **Shift+Enter** for a newline, and **Escape** in the editor to stop an active reply. Follow-up questions reuse the current Codex thread. **New chat** starts a fresh conversation in the same folder. Changing folders starts a fresh conversation as well.

Kipivo launches Codex with read-only permissions. The CLI can read local files and send relevant context to the configured model service. Model requests use your Codex account. The web account and API are independent of this local connection. See [desktop behavior and packaging](./docs/desktop.md) for discovery, privacy, and troubleshooting.

## Run and check the workspace

| Command                                      | Purpose                                                                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev Ada`                               | Run the TypeScript CLI and print `Hello, Ada!`.                                                                            |
| `pnpm dev:desktop-ui`                        | Preview the desktop interface at [port 1420](http://127.0.0.1:1420). Copy a draft to the clipboard without starting Codex. |
| `pnpm dev:api`                               | Run only the API and check [its health endpoint](http://127.0.0.1:3101/api/health).                                        |
| `pnpm build`                                 | Build the API, web server and desktop frontend with Turbo.                                                                 |
| `pnpm build:desktop`                         | Build and package the native app for the host platform.                                                                    |
| `pnpm start:api`, `pnpm start:web`           | Serve the built applications in separate terminals after configuring PostgreSQL and Better Auth.                           |
| `pnpm lint`, `pnpm format:check`             | Run Oxlint and Oxfmt without changing files.                                                                               |
| `pnpm format`, `pnpm fix`                    | Format files or apply lint fixes followed by formatting.                                                                   |
| `pnpm typecheck`, `pnpm test`                | Run workspace type checks or automated tests.                                                                              |
| `pnpm check`                                 | Check formatting, lint, architecture, skills, migrations, types, tests and application builds.                             |
| `pnpm check:all`                             | Run the complete workspace check plus Rust formatting, Clippy and native tests.                                            |
| `pnpm test:browser:install`, `pnpm test:e2e` | Install a project-local Chromium runtime, then exercise the web and desktop flows.                                         |
| `pnpm test:agent`                            | Make two live Codex requests in a disposable sample project. This is opt-in and consumes model usage.                      |

Lefthook checks the staged snapshot with Oxlint and Oxfmt before a commit and runs `pnpm check` before a push. Use `pnpm exec lefthook install` to restore missing hooks. See [shared caches and GitHub Actions](./docs/builds.md) for offline checks, CI and platform artifacts.

## Navigate the repository

- [Architecture](./ARCHITECTURE.md) maps applications, shared TypeScript packages, Rust crates, and permitted dependencies.
- [Contributor guidance](./AGENTS.md) describes the conventions, checks and project skills. Documentation and project skills use English.
- [Project skills](./.agents/skills) include Kipivo workflows for tooling, desktop, web and API development. Claude and Cursor use relative links to these files. pnpm installs additional local skills from approved TanStack, Voidmix UI and Drizzle dependencies.
- [Third-party notices](./THIRD_PARTY_NOTICES.md) and the [skills lockfile](./skills-lock.json) record vendored skill sources. Run `pnpm check:skills` to verify their hashes and aliases.
