<img align="right" src="apps/desktop/src/kipivo.svg" width="88" height="88" alt="Kipivo logo" />

# Kipivo

Kipivo is a local-first coding assistant for the desktop and terminal. Trace a feature across files, review a patch side by side, or ask a question about a Git diff. Use a local model or a hosted provider, with or without a Kipivo account.

[Desktop](#start-here-desktop) · [CLI](#start-here-terminal) · [Build from source](#develop) · [Documentation](docs/README.md)

## Get Kipivo

Find published archives on [GitHub Releases](https://github.com/kipivo/kipivo/releases) or [build from the `canary` branch](#develop).

| Platform | Desktop                                                                           | Standalone CLI                                                     |
| -------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| macOS    | Apple silicon · [Build for Intel](docs/desktop/releases.md#build-a-local-package) | [Apple silicon · Build for Intel](docs/cli.md#run-on-macos)        |
| Windows  | Windows 11 x64 with WebView2                                                      | [Windows x64](docs/cli.md#run-on-windows)                          |
| Linux    | Use the CLI                                                                       | [x64 and ARM64](docs/cli.md#run-on-linux) with glibc 2.34 or newer |

Verify your download against its [desktop manifest](docs/desktop/releases.md#install-or-upgrade) or [CLI checksum](docs/cli.md#platform-notes). The macOS app uses ad hoc signing without notarization. The Windows app is unsigned.

## Start here (desktop)

Extract the desktop ZIP. Move `Kipivo.app` to Applications on macOS. On Windows, run `Kipivo.exe` with `Helpers` and `Resources` beside it.

On first launch, choose **Sign in to Kipivo** to sync preferences or **Use on this device** to work with your own API key or local tools. Kipivo remembers your choice.

1. Choose **Open project** and select a folder you can share with your model.
2. Open **Settings → Models → Add model**. Choose a preset or enter a model ID, protocol and base URL under **Advanced options**.
3. Choose **Test connection**, then **Save and use**.
4. Select **Ask only** and try “Where does this app start? Trace the first request and show me the files you used.”

Expand the tool steps to see what Kipivo read. Choose **Review before changing** to inspect a proposed patch, or **Change automatically** to grant direct write access.

> **What leaves your computer?** Even in read-only mode, a remote model can receive your prompt, attachments and excerpts from project files.

## Start here (terminal)

[Install the CLI](docs/cli.md#platform-notes) and put `kipivo` on your `PATH`. The CLI runs independently of the desktop app. Try this [offline command](docs/cli.md#explore-project-code) in a POSIX shell at the root of a Git repository.

```sh
kipivo git-summary --root "$PWD"
```

For chat, [connect a hosted provider](docs/cli.md#remote-provider) or point Kipivo at a local OpenAI-compatible server. This example assumes a keyless server. Replace `local-model` and `8080` with its model ID and port.

```sh
kipivo provider add --name Local --model local-model --base-url http://127.0.0.1:8080/v1
kipivo ask --provider Local "Which files should I read first?"
git diff --stat | kipivo ask --provider Local "Which areas changed most?"
kipivo repl --provider Local
```

File tools start read-only. In the REPL, `/help` lists commands and `/exit` ends the session. Switching connections with `/model` starts a fresh, read-only chat. See [file changes and undo](docs/cli.md#file-changes-and-undo) before enabling writes.

## Desktop workflows

### Schedule a project update

Type `/schedule Every Monday at 9:15 am summarize meeting notes` in chat. Check the project, model, time zone and next run dates before confirming. Each [routine](apps/docs/content/docs/tasks.mdx) starts a fresh, read-only conversation.

By default, a run needs an open desktop session for its owner. Enable **Allow runs after sign-out or exit** only if you want work to continue while the app is closed. Each run can incur model charges. The [CLI service](docs/cli.md#tasks-and-routines) stores task records but does not execute them.

### Search the web with DeepSeek

Turn on **DeepSeek web search** and ask for a dated source. Look for **Search the web** in the activity list. **Search project** only reads local files.

- **Local profile** — The official DeepSeek connection can use its saved model key after the configured Kipivo site confirms search is enabled.
- **Signed in** — Kipivo tries the account search key first. The official model key is eligible only when the service reports that no account key is configured.

Queries go to DeepSeek and may incur charges. See [search routing and limits](docs/desktop/agent-runtime.md#deepseek-web-search).

### Connect local tools

Use **Settings → Local tools** to connect Codex CLI, Pi CLI or an Agent Client Protocol (ACP) agent. Check the executable and project before approving launch. [External agents](docs/desktop/agent-runtime.md#external-sessions) run as your OS user and may have access outside the project.

## Accounts and storage

Desktop and CLI keep separate connections, histories and tasks. If a model is missing, check the active profile.

| Client                                                            | Installed           | Development             |
| ----------------------------------------------------------------- | ------------------- | ----------------------- |
| [Desktop](docs/desktop/architecture.md#persistence-and-isolation) | `~/.kipivo/desktop` | `~/.kipivo/development` |
| [CLI](docs/cli.md#profiles-and-settings)                          | `~/.kipivo/cli`     | `~/.kipivo/cli-dev`     |

Model keys are stored in plain text in each profile’s `providers.json`. Keep backups private. The desktop shares model connections and local tools across identities. Custom instructions saved while signed in can sync to the account. Keep secrets out of them.

Signing in leaves your local chats, tasks and instructions in place. In **Settings → Account**, choose **Copy chats** to keep both copies on this computer and enable account history, or **Move tasks** to transfer eligible finished tasks, templates and paused schedules. Each action needs separate confirmation.

Desktop chat history is optional. **Delete history** removes saved chats for the current profile. Save drafts and file edits before switching accounts or closing a window. CLI conversations stay in memory by default.

## Develop

Use the Bun, Node.js and Go versions in [mise.toml](mise.toml). Native builds also need [Rust and Cargo](Cargo.toml). From the repository root, install dependencies and check the toolchain.

```sh
bun install --frozen-lockfile
bun run cli doctor
```

| Goal                                      | Command                  |
| ----------------------------------------- | ------------------------ |
| Open the desktop app on macOS or Windows  | `bun run dev:desktop`    |
| Explore the CLI from source               | `bun run dev:cli --help` |
| Start Web and API on ports 3100 and 3101  | `bun run dev:web`        |
| Start the documentation site on port 3200 | `bun run dev:docs`       |
| Start the optional relay on port 3102     | `bun run dev:relay`      |

To test sign-in or web search from a local profile, start `bun run dev:web` before the desktop app. With no `DATABASE_URL`, the development API uses in-memory PGlite. Accounts and synced preferences disappear on restart. See [database setup](docs/services/database-and-api.md) for persistent storage.

Edit [translations](locales/README.md) in `locales/en/` and `locales/zh-CN/`. Each interface loads its own messages and the shared labels.

### Verify and package

`bun run check` runs workspace checks, tests and builds. On a supported desktop host, `bun run check:all` adds Go, WebView bindings and Rust checks. On Linux, use `bun run cli check rust` for native code.

- [Build the desktop app](docs/desktop/releases.md#build-a-local-package) with `bun run build:desktop`. Verify the archive in `apps/desktop/dist/` with `bun run cli desktop verify-bundle`.
- [Build the CLI](docs/cli.md#build-from-source) with `bun run build:cli`. The verified archive and checksum go to `crates/cli/dist/`.

### Clean build outputs

Preview cleanup with `bun clean --dry-run`. The default removes archives, embedded WebView assets, service builds and Rust’s `target/` directory. Preview with `bun clean --no-rust --dry-run` to keep incremental Rust builds.

## Architecture at a glance

The [desktop WebView](apps/desktop/src) talks to a [Go host](internal/host) that manages permissions, terminals, file changes and scheduled work. The host runs [the Rust core](crates/core) as a local helper. The [CLI](crates/cli) links the same core directly or connects to [`kipivo serve`](docs/cli.md#local-core-service). Both use the [Rust agent loop](crates/agent) for streaming and tool calls.

[System architecture](ARCHITECTURE.md) · [Design decisions](docs/adr/README.md) · [Contributing](AGENTS.md)
