# Desktop development

The desktop app uses React and Vite in a Tauri 2 WebView. The [host](../apps/desktop/src-tauri/src/main.rs) owns the folder picker and active conversation. The [Rust agent crate](../crates/agent) launches the local Codex CLI and forwards public messages and work status through a Tauri channel. The [client reducer](../packages/client/src/agent.ts) keeps the transcript in memory.

## Run the app

1. Install the [platform prerequisites](https://v2.tauri.app/start/prerequisites/), Rust with Clippy and rustfmt, and the workspace dependencies. The [mise configuration](../mise.toml) pins the development toolchain.
2. Check `codex --version` and `codex login status`. Install the [Codex CLI](https://developers.openai.com/codex/cli/) or run `codex login` if needed. Do not put credentials in the frontend environment.
3. Run `pnpm dev:desktop`. Tauri starts Vite at `http://127.0.0.1:1420`. Stop any standalone `pnpm dev:desktop-ui` preview first.
4. Choose a project you trust. Try asking which file starts the application and follow up by asking how it is tested. Use **Stop reply** to interrupt a turn. Use **Edit prompt** after a failed turn to revise and resend the question.

The desktop searches the process PATH and common installation directories, including Homebrew and nvm on macOS. For a nonstandard installation, set `KIPIVO_CODEX_BIN` to an absolute executable path in the environment that starts the app. A desktop launcher may have a different PATH from your terminal.

## Recover a chat

**New chat** clears the conversation and keeps the visible folder. Reloading the window clears both the conversation and its folder. The editor accepts drafts while the host resets, and sending stays disabled until the host confirms the reset. If a previous reply is still running, select **Stop previous reply and retry** to cancel it and finish opening a clean chat.

Stopping targets the active reply. If Codex already finished and the final message is still in transit, the completed reply appears in the transcript. A confirmed cancellation shows **Stopped**.

## Understand the trust boundary

- The native picker chooses the directory. Without a project, the CLI starts in a scratch folder under the local application data directory. The working directory gives the CLI context. Read-only mode does not confine reads to that folder.
- The adapter uses [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive/) with a read-only sandbox. It ignores user configuration and rule files, retains CLI authentication, and supplies the prompt through standard input. The app has no arbitrary shell or filesystem command exposed to the WebView.
- The Codex model service receives prompts and may receive local file contents. Only use projects whose contents you can share. Kipivo keeps its transcript in memory. Codex can persist its own session files for follow-ups. Resetting the visible chat does not delete those files.
- One turn can run at a time. The app limits prompts to 16,000 characters and stops a turn after ten minutes. It filters raw tool output, diagnostics and internal events. Public Markdown responses cannot fetch remote images or navigate the WebView.
- The browser preview can edit and copy a prompt. Native execution requires the desktop app. Neither the local API nor a web account is required to use the installed app.

## Desktop environments

You can install both builds together. Each has its own application ID and executable. Each remembers its own language and appearance preferences. Both use the same local Codex CLI and its existing login.

| Environment | App name   | Application ID           | Executable           | Default bundle directory     |
| ----------- | ---------- | ------------------------ | -------------------- | ---------------------------- |
| Dev         | Kipivo Dev | `com.kipivo.desktop.dev` | `kipivo-desktop-dev` | `target/dev/release/bundle/` |
| Prod        | Kipivo     | `com.kipivo.desktop`     | `kipivo-desktop`     | `target/release/bundle/`     |

`pnpm dev:desktop` starts the Dev app with Vite and Cargo's debug executable, `kipivo-desktop`. Tauri renames the executable to `kipivo-desktop-dev` when packaging with `pnpm build:desktop:dev`. Both installers use optimized builds with embedded assets. `pnpm build:desktop` and `pnpm build:desktop:prod` keep the production application ID.

The [environment script](../apps/desktop/scripts/environment.mjs) derives the Dev identity and main window title from the [production configuration](../apps/desktop/src-tauri/tauri.conf.json). Tauri uses the application ID for its local data paths, including the scratch directory for a chat without a selected folder.

Set `CARGO_TARGET_DIR` once to choose a shared output root. Prod writes to `<root>/release/bundle/` and Dev writes to `<root>/dev/release/bundle/`. Relative paths start at `apps/desktop/src-tauri/`, where Tauri runs Cargo. For example, `CARGO_TARGET_DIR=../artifacts` puts both builds under `apps/desktop/artifacts/`.

## Package and verify

Run `pnpm check:tauri`, then build the desired environment. Tauri builds the frontend first. Use `pnpm build:desktop:dev --ci --bundles app` for an application-only build on macOS. The [desktop workflow](../.github/workflows/desktop.yml) builds a macOS DMG, a Windows NSIS installer and a Debian package on their host systems.

Local macOS bundles use [ad-hoc signing](https://v2.tauri.app/distribute/sign/macos/). Public distribution requires the appropriate platform signing credentials and Apple notarization. The workflow stores test artifacts without publishing a release.

Launch the bundle with Vite stopped. Check folder selection, a follow-up, cancellation and a new chat. `pnpm test:e2e` uses a simulated native bridge. `pnpm test:agent` runs two live model requests against a temporary TypeScript file, checks that the session continues and verifies the fixture stayed unchanged. It requires an authenticated CLI and is excluded from normal CI.
