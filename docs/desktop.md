# Desktop development

The desktop app uses React and Vite in a Tauri 2 WebView. The [native chat commands](../apps/desktop/src-tauri/src/chat.rs) own the folder picker and call an [in-memory session](../apps/desktop/src-tauri/src/chat/session.rs). The [Rust agent crate](../crates/agent) launches the local Codex CLI and forwards public messages and work status through a Tauri channel. The [client reducer](../packages/client/src/agent.ts) keeps the transcript in memory. See the [local runtime design](./local-runtime.md) for IPC, state ownership and provider boundaries.

## Run the app

1. Install the [platform prerequisites](https://v2.tauri.app/start/prerequisites/), Rust with Clippy and rustfmt, and the workspace dependencies. The [mise configuration](../mise.toml) pins the development toolchain.
2. Check `codex --version` and `codex login status`. Install the [Codex CLI](https://developers.openai.com/codex/cli/) or run `codex login` if needed. Do not put credentials in the frontend environment.
3. Run `pnpm dev:desktop`. Tauri starts Vite at `http://127.0.0.1:1420`. Stop any desktop preview first.
4. Choose a project you trust. Try asking which file starts the application and follow up by asking how it is tested. Use **Stop reply** to interrupt a turn. Use **Edit prompt** after a failed turn to revise and resend the question.

The desktop searches the process PATH and common installation directories, including Homebrew and nvm on macOS. For a nonstandard installation, set `KIPIVO_CODEX_BIN` to an absolute executable path in the environment that starts the app. A desktop launcher may have a different PATH from your terminal.

On Windows, the agent converts canonical paths to ordinary drive paths when the conversion preserves their meaning. For a network share or a path that requires the extended Windows prefix, use a native `codex.exe`. The app rejects these paths for batch launchers to avoid running in the wrong directory.

## Develop in a browser

Run `pnpm dev:web` inside `apps/desktop`, or use either command from the repository root.

```sh
pnpm --filter desktop dev:web
pnpm dev:desktop-web
```

Open [the desktop UI](http://127.0.0.1:1420). One command starts three Vite servers with hot reload. The desktop page uses port 1420, the website uses 3100 and the API uses 3101. Stop any existing services on those ports first. Press **Ctrl+C** to stop all three.

- Choose **Sign in**. The approval page opens in a new tab. If the browser blocks it, use the link below the code. Create a disposable account, compare the codes and approve. The desktop bearer token stays in the current tab's memory. Reloading clears it, while the website keeps its own cookie. Choose **Sign out of desktop** before reloading to revoke the device session.
- The API uses in-memory PGlite even when the workspace has a configured database. Restarting it discards test accounts. The launcher disables external email delivery and social login.
- **Choose folder** cycles through sample folder names. Send and stop a simulated reply or start a new chat. This page has no native IPC, file access or Codex process. Use `pnpm dev:desktop` to test those operations. For layout and draft editing alone, `pnpm dev:desktop-ui` starts only Vite.

To run the browser checks, stop the development command first. Install Chromium once with `pnpm test:browser:install`, then run `pnpm --filter desktop test:web`. The tests start their own disposable environment and stop it on completion.

## Generate IPC bindings

The [Rust command list](../apps/desktop/src-tauri/src/main.rs) drives both the Tauri handler and the TypeScript bindings. Register commands there and derive `specta::Type` on public payloads and errors. After changing a command or a channel event, run the following from the repository root.

```sh
pnpm --filter desktop generate
pnpm --filter desktop typecheck
pnpm --filter desktop test
pnpm check:desktop
```

Commit the [chat bindings](../apps/desktop/src/lib/chat.bindings.gen.ts), [account bindings](../apps/desktop/src/lib/account.bindings.gen.ts) and [shared event type](../packages/client/src/agent-event.gen.ts) with the Rust change. The browser and TypeScript builds use these files directly and need no Rust toolchain. Each adapter can import only its own command group. The architecture checks enforce this rule. The shared reducer imports just the event type.

Keep the [wire examples](../apps/desktop/contracts/ipc.json) in sync with public inputs, results and errors. The adapter tests exercise the examples against a simulated host. The native checks run the registered handlers in Tauri's mock runtime and compare freshly generated files with the checked-in copies. A missing or stale file fails CI without rewriting the source tree.

## Sign in through the browser

1. Start `pnpm dev:web` and `pnpm dev:desktop` in separate terminals. Choose **Sign in** beside the appearance controls.
2. Sign in or create an account in the system browser. If it does not open, visit the address shown in the app and enter the eight-character code.
3. Check the account email and compare the code with your own desktop window. Choose **Codes match, sign in** only if both are correct. Decline unexpected requests. Return to the desktop app and allow a few seconds for the account to appear.

Each code lasts ten minutes. The desktop retries automatically if the connection drops or the server asks it to slow down. While **Cancel sign-in** is available, press **Esc** or choose that button to cancel and continue editing. Cancellation preserves any established session. During **Finishing sign-in**, the app waits for the operating system to confirm the save. Wait for the result, then sign out if needed. If you decline or the code expires before this step, start again from the app.

New desktop sessions appear as **Kipivo Desktop** in the web account's device list. The name identifies the client software. Check the session time before revoking a session if you use several computers.

Kipivo saves its desktop session in macOS Keychain, Windows Credential Manager or Linux Secret Service. Unlock the credential store if prompted. If it cannot be read, **Continue sign-in** retries access and allows a temporary sign-in without overwriting an unreadable entry. If the store remains unavailable or rejects the initial write, the app keeps the new session in WebView memory until you reload or quit and displays a notice. It never writes a plaintext fallback file.

Only confirmed saves can restore a session. The next startup discards any unfinished save. Unlock the store and retry if cleanup fails. Desktop credentials issued before device sessions were marked separately require a new sign-in. You can revoke an old session from your web account.

The app checks the saved session at startup and when you return to the window, with at least 30 seconds between automatic checks. If the credential store is locked, automatic checks pause. Unlock the store and select your account to retry. On Linux, you can start Secret Service and retry without restarting Kipivo. If the server confirms a session has expired, the app clears the displayed account even when the credential store refuses deletion. Select **Continue sign-in** to retry or use a temporary session.

Choose your account and **Sign out of desktop** to delete the saved credential and revoke that session. If another instance has switched accounts, Kipivo refreshes the displayed account and leaves the replacement session intact. Check the new email before signing out again. If deletion fails, unlock the credential store and sign out again. If deletion succeeds but the server cannot confirm revocation, the app reports that only local sign-out succeeded. Check active sessions in the web app and revoke the device there. The browser and Codex CLI keep their own sessions.

### Test without the system credential store

Start a local test website with `pnpm dev:web` using an empty `DATABASE_URL` for a disposable database. In another terminal, explicitly enable temporary storage for the desktop development process.

```sh
KIPIVO_DEV_TOKEN_STORE=temporary pnpm dev:desktop
```

Use a disposable account. This mode stores the bearer value in a temporary file without encryption. The native host holds the only file handle. Reloading the WebView can restore the session during the same run. Signing out closes the file and attempts server revocation. The operating system removes the file when the last handle closes, including on process exit. Quitting alone does not revoke a server session.

This option requires a debug development host, a `.dev` application ID and a loopback website. Packaged applications exclude the temporary backend. An unavailable system credential store never enables it automatically.

### Configure the web origin

Set `KIPIVO_WEB_URL` in the environment that starts or builds the native app. Use the public origin from `BETTER_AUTH_URL`, with no credentials, path, query or fragment. Dev defaults to `http://127.0.0.1:3100` and accepts HTTP only for loopback. Prod requires an explicit HTTPS origin. A build without a valid origin keeps local chat available and reports the missing configuration when you select **Sign in**.

```sh
KIPIVO_WEB_URL=http://127.0.0.1:3200 pnpm dev:desktop
KIPIVO_WEB_URL=https://app.example.com pnpm build:desktop:prod
```

The WebView calls the public web origin through Better Auth with cookies omitted. The API allows the bundled origins `tauri://localhost` and `http://tauri.localhost`. The Vite origin `http://127.0.0.1:1420` is supported with a loopback website. For a remote website use a bundled build. Proxies must forward `OPTIONS`, `Origin`, preflight headers and `Authorization`.

Set the public `KIPIVO_WEB_URL` repository variable for the Desktop workflow. Changing the origin requires a rebuild. Keep database credentials and the Better Auth secret on the API server. When upgrading an existing database, apply the [device authorization migration](./database.md#use-an-existing-postgresql-server) before enabling desktop sign-in.

## Recover a chat

**New chat** clears the conversation and the old draft, and keeps the visible folder. Reloading the window clears both the conversation and its folder. You can type while the host resets. The editor keeps those edits and enables sending once the host confirms the reset. If a previous reply is still running, select **Stop previous reply and retry** to cancel it and finish opening a clean chat.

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

Run `pnpm check:desktop`, then build the desired environment. Tauri builds the frontend first. Use `pnpm build:desktop:dev --ci --bundles app` for an application-only build on macOS. The [desktop workflow](../.github/workflows/desktop.yml) builds a macOS DMG, a Windows NSIS installer and a Debian package on their host systems.

Local macOS bundles use [ad-hoc signing](https://v2.tauri.app/distribute/sign/macos/). Public distribution requires the appropriate platform signing credentials and Apple notarization. The workflow stores test artifacts without publishing a release.

Launch the bundle with Vite stopped. Check folder selection, a follow-up, cancellation and a new chat. `pnpm test:e2e` uses a simulated native bridge. `pnpm test:agent` runs two live model requests against a temporary TypeScript file, checks that the session continues and verifies the fixture stayed unchanged. It requires an authenticated CLI and is excluded from normal CI.
