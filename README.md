# Kipivo

<a href="https://deepwiki.com/kipivo/kipivo">
  <picture>
    <source srcset="https://devin.ai/assets/askdeepwiki.png" />
    <img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" width="117" height="20" />
  </picture>
</a>

Kipivo is a work in progress. Its Tauri desktop app can work on projects with the [built-in agent](./docs/desktop.md#use-the-built-in-agent), Codex CLI, [Pi](./docs/desktop.md#use-pi-in-chat) or a configured [ACP agent](./docs/desktop.md#use-an-external-acp-agent). You can also sign in to a Kipivo account through the system browser. The web app supports email and password accounts through a separate API. You can run either surface on its own.

## Get started

Use Node.js 24.x and pnpm 12.30.1 as specified in the root [package manifest](./package.json). If you use [mise](https://mise.jdx.dev/), run `mise install` to install the Node.js, Rust, and sccache versions in [mise.toml](./mise.toml). Install pnpm separately if your shell does not already provide it.

```sh
pnpm install --frozen-lockfile
pnpm dev:web
```

Open [the local web app](http://127.0.0.1:3100), open **Sign in**, and choose **Create account**. The command starts TanStack Start on port 3100 and the Nitro, Vite and Hono API on port 3101. Better Auth manages sessions. The browser uses the shared oRPC contract to read the current account.

With no database configuration, development uses in-memory PGlite. Restarting the API clears those accounts. To keep accounts, stop the development servers, run `pnpm db:setup` with Docker running, then start `pnpm dev:web` again. See [database setup](./docs/database.md) for external PostgreSQL, migrations and worktree-specific ports.

## Chat with a local coding agent

Install the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. To chat, [connect a model](./docs/desktop.md#use-the-built-in-agent) or install and sign in to [Codex CLI](https://developers.openai.com/codex/cli/) or [Pi](./docs/desktop.md#use-pi-in-chat). You can build and explore the app without either agent.

```sh
pnpm dev:desktop
```

This opens **Kipivo Dev** with Vite and Cargo's debug executable. The packaged Dev and Prod apps include Node.js for the built-in agent. Users can connect a model without installing a runtime. The apps use distinct application IDs and executable names, so you can install them side by side. See [desktop environments](./docs/desktop.md#desktop-environments) for package names and output locations.

To try [desktop sign-in](./docs/desktop.md#sign-in-through-the-browser), keep `pnpm dev:web` running alongside `pnpm dev:desktop`. Choose **Sign in** in Kipivo Dev, sign in or register in the browser, and approve only after comparing the codes. You can skip this step for local chat.

For [desktop development in a browser](./docs/desktop.md#develop-in-a-browser), run `pnpm dev:desktop-web` and open [the desktop UI](http://127.0.0.1:1420). This starts the local website and API with a disposable database. Sign-in uses Better Auth. The folder picker and chat use simulated data, so you can work without Rust or Codex.

Choose a folder and ask a question, or paste code without opening a project. Press **Enter** to send, **Shift+Enter** for a newline, and **Escape** in the editor to stop an active reply. Follow-up questions reuse the current agent session. **New chat** starts a fresh conversation in the same folder. Switching model sources keeps the chat, folder and draft. Your next message automatically includes relevant earlier exchanges for the new source. Changing folders starts a fresh conversation.

Use the [model picker](./docs/desktop.md#choose-a-model) next to Send to select a model from Codex, Pi or a configured external connection. Search for `pi` to see its models across providers. After connecting a new provider, open **+** and select **Refresh models**. Codex and Pi share a read-only default. Choose a folder and open [File permissions](./docs/desktop.md#choose-chat-permissions) to allow workspace writes or full access for the rest of this chat. Pi needs full access to run shell commands. Both agents use their own model configuration and can send relevant local files to their model service. The web account and API are independent of this local connection. See [desktop behavior and packaging](./docs/desktop.md) for discovery, privacy, and troubleshooting.

Press **Command+K** on macOS or **Ctrl+K** elsewhere to search projects, chats, messages, models and actions. The [desktop workspace](./docs/desktop.md#organize-projects-and-chats) groups chats by folder. Use **Project details** for Git changes and project notes, and **Activity** to queue work or assign implementation, review and verification to different models. History stays in the current window unless you enable local saving in **Settings**.

Choose **Activity → New background task** for [read-only work that continues after quitting](./docs/desktop.md#run-a-background-task). The [CLI](./docs/cli.md#run-a-background-task) shares the guest queue. The local service saves each submitted task and its result on the device independently of chat history.

## Chat from the command line

The [Kipivo CLI](./docs/cli.md) runs the built-in agent in a terminal and can read files in a selected project. It shares the desktop's local model settings. The development commands use the development profile.

```sh
pnpm dev models
pnpm dev chat --project .
```

If the list is empty, [connect a model](./docs/cli.md#connect-a-model) first. To ship the CLI without a system Node.js dependency, run `pnpm bundle:cli x64 arm64`. The Linux archives appear in `target/cli/`.

## Open a local terminal

Click **Terminal** or press **Ctrl + backtick** in the desktop app. A new tab starts in the selected project or the app's scratch folder. You can run an installed CLI such as `pi` directly. The [local terminal](./docs/desktop.md#use-the-local-terminal) uses your OS account permissions, independently of Codex chat permissions.

## Change the language

Choose **English** or **简体中文** beside the appearance controls. Switching languages keeps form values, drafts, and the current conversation intact. Existing messages stay in their original language.

The web app reads the `kipivo.locale` cookie before the browser’s `Accept-Language` header. The desktop app remembers the choice locally and otherwise uses the system language. Both default to English when no supported language matches.

Edit the [JSON catalogs](./packages/i18n/src/messages) in both languages. Use `common.json` for web, `app.json` for desktop and `shared.json` for language and appearance labels. Run `pnpm typecheck` to refresh the English declarations and check translation calls. The [localization guide](./.agents/skills/kipivo-i18n/SKILL.md) covers ICU placeholders and adding languages.

## Run and check the workspace

| Command                                         | Purpose                                                                                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev Ada`                                  | Run the TypeScript CLI and print `Hello, Ada!`.                                                                            |
| `pnpm dev:desktop-ui`                           | Preview the desktop interface at [port 1420](http://127.0.0.1:1420). Copy a draft to the clipboard without starting Codex. |
| `pnpm dev:desktop-web`                          | Run the desktop UI, local sign-in and simulated chat together in a browser.                                                |
| `pnpm --filter desktop test:web`                | Start the browser development environment and test it in Chromium.                                                         |
| `pnpm --filter desktop generate`                | [Regenerate IPC bindings](./docs/desktop.md#generate-ipc-bindings) and the shared agent event type from Rust.              |
| `pnpm dev:api`                                  | Run only the API and check [its health endpoint](http://127.0.0.1:3101/api/health).                                        |
| `pnpm build`                                    | Build the API, web server and desktop frontend with Turbo.                                                                 |
| `pnpm build:desktop:dev`                        | Package Kipivo Dev for the host platform.                                                                                  |
| `pnpm build:desktop`, `pnpm build:desktop:prod` | Package the production app, Kipivo, for the host platform.                                                                 |
| `pnpm clean:desktop`                            | [Clear local Rust debug artifacts](./docs/desktop.md#clean-desktop-builds) while keeping compiled dependencies.            |
| `pnpm start:api`, `pnpm start:web`              | Serve the built applications in separate terminals after configuring PostgreSQL and Better Auth.                           |
| `pnpm lint`, `pnpm format:check`                | Run Oxlint and Oxfmt without changing files.                                                                               |
| `pnpm format`, `pnpm fix`                       | Format files or apply lint fixes followed by formatting.                                                                   |
| `pnpm typecheck`, `pnpm test`                   | Check TypeScript or run all Vitest projects once.                                                                          |
| `pnpm test --project desktop`                   | Run a single project by package name. Use `scripts` for the root scripts.                                                  |
| `pnpm test:watch`, `pnpm test:coverage`         | Watch for changes or collect [workspace coverage](./docs/builds.md#run-vitest).                                            |
| `pnpm check`                                    | Check formatting, lint, architecture, skills, migrations, types, tests and application builds.                             |
| `pnpm check:all`                                | Run the complete workspace check plus Cargo dependency checks, Rust formatting, Clippy and native tests.                   |
| `pnpm test:browser:install`, `pnpm test:e2e`    | Install a project-local Chromium runtime, then exercise the web and desktop flows.                                         |
| `pnpm test:agent`                               | Make two live Codex requests in a disposable sample project. This is opt-in and consumes model usage.                      |

Lefthook checks the staged snapshot with Oxlint and Oxfmt before a commit and runs `pnpm check` before a push. Use `pnpm exec lefthook install` to restore missing hooks. See [shared caches and GitHub Actions](./docs/builds.md) for offline checks, CI and platform artifacts.

## Navigate the repository

- [Architecture](./ARCHITECTURE.md) maps applications, shared TypeScript packages, Rust crates, and permitted dependencies. The [local runtime design](./docs/local-runtime.md) covers desktop sessions, account isolation and provider boundaries.
- [Contributor guidance](./AGENTS.md) describes the conventions, checks and project skills. Documentation and project skills use English.
- [Project skills](./.agents/skills) include Kipivo workflows for tooling, localization, desktop, web and API development. Claude and Cursor use relative links to these files. pnpm installs additional local skills from approved TanStack, Voidmix UI and Drizzle dependencies.
- [Third-party notices](./THIRD_PARTY_NOTICES.md) and the [skills lockfile](./skills-lock.json) record vendored skill sources. Run `pnpm check:skills` to verify their hashes and aliases.
