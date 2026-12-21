# Desktop development

The desktop app uses React and Vite in a Tauri 2 WebView. A [TypeScript session](../apps/desktop/src/lib/agent/session.ts) coordinates the Codex, Pi and ACP providers. The [native chat commands](../apps/desktop/src-tauri/src/chat.rs) own the folder picker and process slot. The [Rust agent crate](../crates/agent) launches the selected process and transports bounded lines over stdio. The [client reducer](../packages/client/src/agent.ts) keeps the transcript in memory. See the [local runtime design](./local-runtime.md) for state ownership and IPC.

## Run the app

1. Install the [platform prerequisites](https://v2.tauri.app/start/prerequisites/), Rust with Clippy and rustfmt, and the workspace dependencies. The [mise configuration](../mise.toml) pins the development toolchain.
2. Set up the agent you plan to use. For the default [Codex CLI](https://developers.openai.com/codex/cli/), check `codex --version` and `codex login status`. Run `codex login` if needed. You can also [use Pi](#use-pi-in-chat) or [configure ACP](#use-an-external-acp-agent). Keep credentials out of the frontend environment.
3. Run `pnpm dev:desktop`. Tauri starts Vite at `http://127.0.0.1:1420`. Stop any desktop preview first.
4. Choose a project you trust. Try asking which file starts the application and follow up by asking how it is tested. Use **Stop reply** to interrupt a turn. Use **Edit prompt** after a failed turn to revise and resend the question.

The desktop searches the process PATH and common installation directories, including Homebrew and nvm on macOS. For a nonstandard installation, set `KIPIVO_CODEX_BIN` to an absolute executable path in the environment that starts the app. A desktop launcher may have a different PATH from your terminal.

On Windows, the agent converts canonical paths to ordinary drive paths when the conversion preserves their meaning. For a network share or a path that requires the extended Windows prefix, use a native `codex.exe`. The app rejects these paths for batch launchers to avoid running in the wrong directory.

## Choose a model

Open the model name in the composer. Use the left rail to browse a source or favorites. The Pi icon groups all Pi providers. Open **+** to browse one provider. Search across providers by model name, provider or tool. For example, `pi` lists the models configured through Pi, and `pi gemini` narrows them to Gemini. Matching names from different providers show their source. Star a row to save it on this device. While the picker is open, use the arrow keys and Enter or the displayed number shortcut (Command on macOS, Ctrl elsewhere). Escape closes the picker.

For the default source, the picker lists visible models from the installed Codex CLI’s bundled catalog. Account access can vary. The picker offers the reasoning levels and Fast mode advertised for that model. Fast uses the priority service tier and can consume more quota. Changing models within a source keeps the conversation and permissions. Switching sources keeps the chat, project, draft and permissions.

Switching alone sends no messages. Your next send automatically shares completed questions and visible replies, which may include code. When you return to a resumable thread, Kipivo supplies only the turns it missed. Other sources receive the available conversation again when they restart. To keep earlier messages private, start a new chat before sending.

The current message and any quoted history share a 16,000-character limit. Long conversations use excerpts that prioritize the original task and recent answers. If your message leaves too little room for context, shorten it and send again. A new chat, a confirmed folder change or a reload clears the history.

If discovery is unavailable, **Default model** uses the Codex CLI default and **Configured model** uses the Pi default. The external connection manages its own model. Select **+** at the bottom of the source rail, then **Refresh models** after installing a CLI or connecting another provider. Choose a source to browse its models. Refreshing keeps your chat, folder, draft, selected model and permissions. Environment overrides such as `KIPIVO_ACP_BIN` require restarting the app.

## Choose chat permissions

In the desktop app, choose a folder, then open the lock next to Send or **File permissions** in the model picker. Check the project path in the native confirmation dialog before allowing writes. Cancelling keeps the current permissions. Changing permissions keeps the conversation and draft.

- **Read-only** is the default. Codex and Pi can inspect files and suggest changes. You can return to this mode at any time between replies.
- **Workspace write** lets Codex edit project files and run commands under its `workspace-write` sandbox for this chat. Codex can also allow writes to temporary directories. Pi can create and edit project files without shell access.
- **Full access** allows Codex and Pi to edit files and run commands without a sandbox. Commands can use the network and change or delete files outside the project with your OS permissions.

Codex and Pi share the same setting across models, providers and replies, including stopped or failed replies. To revoke access, open the permission menu and choose **Read-only**. Choosing or removing a folder, starting a new chat or reloading the window resets both agents to read-only. Choosing a folder starts a new conversation and keeps your draft. Stopping a reply or revoking access does not undo changes already made. The browser preview has no permission selector.

## Use Pi in chat

1. Install the [Pi CLI](https://pi.dev/) and check `pi --version`. This integration was tested with Pi 1.10.0. For an npm installation, use `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`.
2. Run `pi` in a terminal. Configure a model provider with `/login` if needed. Open `/model` and press **Ctrl+S** on the model to make it the default for new sessions. You can also use a local model configured in Pi.
3. In the desktop app, open the model picker and choose a model from your configured provider or **Configured model**. Select a trusted folder or start with pasted text. Send a question and a follow-up. Press **Escape** in the editor to stop generation. A confirmed stop keeps the session available for a follow-up.

Each provider in Pi’s offline model listing appears as a separate source. To use an additional provider, run `pi` in the terminal, use `/login` or configure a [compatible endpoint](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md) in Pi, and refresh the picker. Kipivo leaves credentials and endpoint configuration with Pi.

Pi is available in the desktop selector independently of Codex and ACP. Kipivo looks for `pi` on PATH, in common installation directories including `~/.bun/bin` and the platform’s pnpm directory, and in `~/.pi/agent/bin`. If the desktop launcher cannot find it, set `KIPIVO_PI_BIN` to the absolute executable path in the environment that starts Kipivo. For example, in a shell where `pi` resolves to a file, run `KIPIVO_PI_BIN="$(command -v pi)" pnpm dev:desktop`.

The first message starts one local [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) process. It uses Pi's own authentication. When you choose a specific model, Kipivo waits for Pi to accept it before sending your message. No ACP adapter or open terminal is required. The chat sends text only. Run interactive commands such as `/login` in the [terminal](#use-the-local-terminal). If the first message fails because Pi is missing or needs configuration, complete setup, choose **Edit prompt** and send again. Kipivo retries setup only on a new send. If the process disconnects, switch to another source to continue with earlier messages or start a new chat.

The host starts Pi with `--no-session` and enables `read`, `grep`, `find` and `ls` by default. Workspace write adds Kipivo’s project edit and write tools. Full access adds Pi’s built-in edit, write and shell tools instead. Changing permissions closes the old process. Your next send starts a new process with the current permissions and completed chat history. The host disables extension discovery, MCP, skills, prompt templates, themes, automatic context files and trust-gated project configuration. The tool list restricts model actions, but Pi runs with your OS permissions and can read outside the selected folder. Use a trusted Pi installation and configuration.

Kipivo passes `--offline` to suppress startup network activity and automatic helper downloads. Model requests still use the configured provider and can include local files. For content search, make ripgrep (`rg`) available to Pi. File name search requires `fd` or `fdfind`. Pi checks its own `bin` directory and the process PATH. Text chat, file reads and directory listings work without these helpers.

## Use an external ACP agent

To add **External model** to the model picker, set `KIPIVO_ACP_BIN` to the absolute path of a trusted, installed executable in the environment **starting** the desktop app. The program must speak Agent Client Protocol (ACP v1) over newline-delimited JSON on standard input and output with no additional arguments. Configure authentication and any required flags outside Kipivo. Other CLIs need an ACP adapter unless Kipivo supports their protocol directly.

```sh
KIPIVO_ACP_BIN=/absolute/path/to/agent-acp pnpm dev:desktop
```

Choose **External model** in the model picker. The first message starts the program. Follow-ups share one session. Switching sources closes the connection and keeps the chat. Choosing a different folder clears the conversation and keeps the draft. Cancelling the folder picker keeps the current session. Only the ACP option requires this path. Browser previews omit the entire selector.

The external executable runs with its own permissions and can read or modify local files, inherit the native environment and contact its model service. Only configure a program you trust. The ACP client advertises no filesystem or terminal capabilities, supplies no MCP servers and declines agent requests for permission. These limits apply to operations requested through the client. They do not sandbox the executable itself.

The trusted desktop WebView receives raw process output, session identifiers and the working directory needed by ACP. The [TypeScript client](../apps/desktop/src/lib/agent/acp.ts) handles the handshake, permission responses and message filtering. React gets only status and assistant text. The native host chooses the executable and working directory and validates the size and framing of writes. It cannot enforce which protocol methods a compromised WebView might send to the configured executable. Keep remote scripts and untrusted HTML out of the desktop app.

**Stop reply** asks the agent to cancel. If it does not respond within two seconds, the host terminates the process. After a disconnect, switch sources to continue or select **New chat** to start over. Initialization has a 30-second deadline and each prompt has a ten-minute deadline. A working ACP installation needs no additional runtime bundled by Kipivo.

## Use the local terminal

In the desktop app, click **Terminal** or press **Ctrl + backtick**. The first tab starts your system shell in the selected project or the app's scratch directory. Choose the project before opening a tab. Changing projects affects new shells. Existing shells keep their current directories.

Use **New terminal** for up to four independent shells. **Maximize terminal** gives a full-screen program more space. **Hide terminal** keeps the shells running. **Close terminal and stop its shell** ends the active shell. After `exit`, you can read the last output and choose **Restart shell**. Reloading the window or quitting the app closes the sessions.

The local shell runs with your OS account permissions. It can change files and run programs, including an installed `pi` CLI. Changing chat permissions has no effect on the terminal. Terminal traffic stays out of the conversation. Your shell and the programs you run can maintain their own history and network connections. Opening a terminal needs no account or agent configuration. Browser previews have no terminal.

For a native smoke test, use a disposable folder. Verify the current directory and terminal size, resize the window, interrupt a foreground command with **Ctrl+C**, then hide and reopen the panel. Check that closing one tab leaves the other responsive and that quitting releases its shell.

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

Commit the [chat bindings](../apps/desktop/src/lib/chat.bindings.gen.ts), [terminal bindings](../apps/desktop/src/lib/terminal.bindings.gen.ts) and [account bindings](../apps/desktop/src/lib/account.bindings.gen.ts) with the Rust change. Browser and TypeScript builds use the checked-in files without a Rust toolchain. Only the [chat transport](../apps/desktop/src/lib/agent/transport.ts), [terminal adapter](../apps/desktop/src/lib/terminal.ts) and [credential adapter](../apps/desktop/src/lib/account/storage.ts) import their respective command groups. The TypeScript providers parse stdout lines and emit only [client events](../packages/client/src/agent.ts).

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

Stopping targets the active reply. If the agent already finished and the final message is still in transit, the completed reply appears in the transcript. A confirmed cancellation shows **Stopped**.

## Understand the trust boundary

- The native picker chooses the directory. Without a project, the CLI starts in a scratch folder under the local application data directory. The working directory gives the CLI context. Read-only mode does not confine reads to that folder.
- The default adapter uses [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive/) with the [selected sandbox profile](#choose-chat-permissions) on every turn, including follow-ups. It ignores user configuration and rule files, retains CLI authentication, and supplies the prompt through standard input. The chat adapter has no shell or filesystem command.
- The main WebView can start a local shell and send arbitrary keystrokes. Treat code running there as trusted local code. Keep untrusted scripts, HTML and remote navigation out of the window. Terminal output cannot invoke the opener or request clipboard access through escape sequences.
- The configured model service receives prompts and may receive local file contents. Only use projects whose contents you can share. Kipivo keeps its transcript in memory. Pi chat uses an in-memory session. Codex and external agents can persist their own session files for follow-ups. Resetting the visible chat does not delete those files.
- One turn can run at a time. The app limits prompts to 16,000 characters and stops a turn after ten minutes. It filters raw tool output, diagnostics and internal events. Public Markdown responses cannot fetch remote images or navigate the WebView.
- The browser preview can edit and copy a prompt. Native execution requires the desktop app. Neither the local API nor a web account is required to use the installed app.

## Desktop environments

You can install both builds together. Each has its own application ID and executable. Each remembers its own language and appearance preferences. Both use the same locally installed agents and their existing logins.

| Environment | App name   | Application ID           | Executable           | Default bundle directory     |
| ----------- | ---------- | ------------------------ | -------------------- | ---------------------------- |
| Dev         | Kipivo Dev | `com.kipivo.desktop.dev` | `kipivo-desktop-dev` | `target/dev/release/bundle/` |
| Prod        | Kipivo     | `com.kipivo.desktop`     | `kipivo-desktop`     | `target/release/bundle/`     |

`pnpm dev:desktop` starts the Dev app with Vite and Cargo's debug executable, `kipivo-desktop`. Tauri renames the executable to `kipivo-desktop-dev` when packaging with `pnpm build:desktop:dev`. Both installers use optimized builds with embedded assets. `pnpm build:desktop` and `pnpm build:desktop:prod` keep the production application ID.

The [environment script](../apps/desktop/scripts/environment.mjs) derives the Dev identity and main window title from the [production configuration](../apps/desktop/src-tauri/tauri.conf.json). Tauri uses the application ID for its local data paths, including the scratch directory for a chat without a selected folder.

Set `CARGO_TARGET_DIR` once to choose a shared output root. Prod writes to `<root>/release/bundle/` and Dev writes to `<root>/dev/release/bundle/`. Relative paths start at `apps/desktop/src-tauri/`, where Tauri runs Cargo. For example, `CARGO_TARGET_DIR=../artifacts` puts both builds under `apps/desktop/artifacts/`.

## Clean desktop builds

The development profile keeps file names and line numbers for Kipivo backtraces and omits debug information for third-party crates. To inspect local variables in Kipivo code, set `CARGO_PROFILE_DEV_DEBUG=2` for that build.

Run `pnpm clean:desktop --dry-run` to preview cleanup. Stop the desktop development process, then run `pnpm clean:desktop` to remove debug artifacts for the workspace crates. Cargo keeps compiled third-party dependencies, release builds and packaged apps. The next desktop build recompiles the workspace crates. Cleanup runs only when requested.

## Package and verify

Run `pnpm check:desktop`, then build the desired environment. Tauri builds the frontend first. Use `pnpm build:desktop:dev --ci --bundles app` for an application-only build on macOS.

The [Desktop workflow](../.github/workflows/desktop.yml) runs native checks on Windows for pushes and relevant pull requests. For a manual check, select **Actions → Desktop → Run workflow** and choose `windows` (default), `macos`, `linux` or `all`. Leave **Build and upload installers** unchecked to run only the checks. Select it and choose `dev` or `prod` to build and upload the Windows NSIS installer, macOS DMG or Debian package for each selected platform after its checks pass.

Local macOS bundles use [ad-hoc signing](https://v2.tauri.app/distribute/sign/macos/). Public distribution requires the appropriate platform signing credentials and Apple notarization. The workflow stores test artifacts without publishing a release.

Launch the bundle with Vite stopped. Check folder selection, a follow-up, cancellation and a new chat. `pnpm test:e2e` uses a simulated native bridge. `pnpm test:agent` runs two live model requests against a temporary TypeScript file, checks that the session continues and verifies the fixture stayed unchanged. It requires an authenticated CLI and is excluded from normal CI.
