# Desktop development

The desktop app uses React and Vite in a Tauri 2 WebView. A [TypeScript session](../apps/desktop/src/lib/agent/session.ts) coordinates the built-in runtime, Codex, Pi and ACP providers. The [native chat commands](../apps/desktop/src-tauri/src/chat.rs) own the folder picker and process slot. The [Rust agent crate](../crates/agent) launches the selected process and transports bounded lines over stdio. The [client reducer](../packages/client/src/agent.ts) maintains the active transcript. The desktop can save chats to an opt-in local library. See the [local runtime design](./local-runtime.md) for state ownership and IPC.

## Run the app

1. Install the [platform prerequisites](https://v2.tauri.app/start/prerequisites/), Rust with Clippy and rustfmt, and the workspace dependencies. The [mise configuration](../mise.toml) pins the development toolchain.
2. [Connect a model directly](#use-the-built-in-agent) or set up an external tool. For the [Codex CLI](https://developers.openai.com/codex/cli/), check `codex --version` and `codex login status`. Run `codex login` if needed. You can also [use Pi](#use-pi-in-chat) or [configure ACP](#use-an-external-acp-agent). Keep credentials out of the frontend environment.
3. Run `pnpm dev:desktop`. Tauri starts Vite at `http://127.0.0.1:1420`. Stop any desktop preview first.
4. Choose a project you trust. Try asking which file starts the application and follow up by asking how it is tested. Use **Stop reply** to interrupt a turn. Use **Edit prompt** after a failed turn to revise and resend the question.

The desktop searches the process PATH and common installation directories, including Homebrew and nvm on macOS. For a nonstandard installation, set `KIPIVO_CODEX_BIN` to an absolute executable path in the environment that starts the app. A desktop launcher may have a different PATH from your terminal.

On Windows, the agent converts canonical paths to ordinary drive paths when the conversion preserves their meaning. For a network share or a path that requires the extended Windows prefix, use a native `codex.exe`. The app rejects these paths for batch launchers to avoid running in the wrong directory.

## Edit the desktop runtime

Keep `pnpm dev:desktop` running while editing the UI, built-in agent or background service. Vite handles React updates and builds the two Node.js entries separately from Cargo. A failed rebuild leaves the last successful module available. Pass `--no-watch` for a single runtime build without native file watching.

- After an agent update, the current reply finishes normally. The next send starts a new worker with the selected connection, folder, permissions and a bounded transcript of completed exchanges. Private compaction summaries stay with the old worker.
- An active background service keeps its current code until the next service start. Wait for running tasks to finish before using **Stop service** and **Start service** to load changes.
- Rust changes still restart the native host. Local builds use [incremental compilation](./builds.md) for workspace crates by default.

## Use the built-in agent

Both installers include Node.js, the built-in agent, its Pi libraries, ripgrep and agent-browser. Connect a model to start chatting without installing Node.js or Pi or signing in to a Kipivo account. The optional external CLI connections still require their own installations. When running from source with `pnpm dev:desktop`, the agent uses the workspace Node.js executable. Set `KIPIVO_NODE_BIN` to an absolute path to override it during development.

1. Open **Model providers** in the chat header or from **Manage model sources** in the model picker. Choose a preset or **Add a custom provider**. Enter a name, model ID, API base URL and context window in tokens. The endpoint must implement streaming OpenAI Chat Completions and tool calls. Use its API root, such as `http://127.0.0.1:11434/v1`, without the `/chat/completions` suffix.
2. Enter an API key. Only loopback endpoints can omit the key or use HTTP. Choose **Save and use**. Saving selects the connection and makes it the initial selection on the next launch. The first message tests the connection. The settings list lets you edit or remove a connection. Editing the base URL requires a new key for a remote service.
3. Choose a folder and send a request. The built-in agent can list directories and read UTF-8 text files up to 1 MiB. Either native write grant also enables project edits and file creation. These tools stay inside the project even under full access. They have no shell tool. File contents and chat messages may reach your chosen model.
4. After a reply, open **Context usage** in the header. The panel shows the reported token total or a local estimate, the configured window and completed compactions. **Compact** asks the same model to summarize earlier messages. Automatic compaction starts as the input budget fills. Both operations may consume model quota and leave the visible transcript intact.

Provider keys are stored in plain text in `~/.kipivo-dev/providers.json` for Dev and `~/.kipivo/providers.json` for Prod. The files are independent of account sessions and survive sign-out. On Unix, new files use mode `0600`. Use trusted local profiles and endpoints. To remove a key, edit the provider and choose **Remove provider**.

### Search a project or use a browser

Choose a project folder and ask the built-in model to find a symbol and show its file and line number. Search uses ripgrep even in read-only mode. It supports literal text, regular expressions and case-insensitive matching. It respects project ignore files and skips hidden files, links, binary content, files over 1 MiB and directories named `node_modules` or `target`. Each search returns up to 40 matching lines.

For web tasks, install Chrome or Chromium in a standard location and select **Full access**. For example, ask the agent to open a local development URL, click a button and report the resulting heading. The browser can open HTTP(S) pages, read accessibility snapshots, click, fill text, press common navigation keys, scroll, go back and close. It starts with a temporary profile and does not attach to your own browser. Opening a different host starts a fresh session. Cross-host navigation and resources may be blocked. The session closes at the end of the turn. Page content may reach the model and form submissions can change real data. Avoid entering credentials.

These tools belong to built-in desktop chats. External clients manage their own tools. To test the complete built-in path with a local fixture page and a synthetic model, run `pnpm --filter desktop test:tools` on a machine with Chrome or Chromium. The test uses a temporary project and no provider account.

## Organize projects and chats

The **Chat history** sidebar shows the title, latest message preview and activity time for each chat. **Recent** lists pinned chats first, then the most recently active chats. Choose a chat to reopen it, or use **Search chats** to find text in earlier messages. Choose a folder to start a project. **Projects** groups chats by folder. Use **Chat actions** to rename, pin, hide, mark another chat unread or delete a chat. Hidden chats are excluded from ordinary search and the other-chat activity list. In a narrow window, use **Open chat history** to open the list in a drawer. Press Escape to close it.

Press **Command+K** on macOS or **Ctrl+K** elsewhere to search projects, chats, messages in the current chat, models and commands. Use the arrow keys to select a result, Enter to open it and Escape to close the panel. Choosing a project starts a chat there. Choosing a chat restores its visible messages.

Open **Settings** with the gear button or **Command+,** on macOS and **Ctrl+,** elsewhere. Opening it again focuses the existing window. Language and appearance changes apply immediately. Press **Escape** to close settings while a reply continues in the chat window.

Kipivo stores language, appearance and favorite models in `~/.kipivo-dev/preferences.json` for Dev and `~/.kipivo/preferences.json` for Prod. On first launch the desktop app imports earlier WebView preferences. It keeps the last model, reasoning level and speed separate for each account and for guests, even when history is disabled. A missing model falls back to the normal startup choice. Unsupported reasoning and speed settings use the model defaults. Every launch starts with read-only access.

**Save history on this device** is off by default for each Kipivo account and for guests. With saving off, the list lasts until you change accounts, reload or close the window. It saves this window's chats, visible messages, attachment names, step summaries, tasks, review decisions and project notes. Each owner has an unencrypted private directory under `history-v1/` in the application’s local data directory, separate for Dev and Prod, with a manifest and one content-addressed file per conversation. Saving writes only changed conversations and the manifest. Signed-in users have a directory keyed by web origin and user ID. The shared guest directory is visible to anyone using this OS account while signed out. If a single conversation file is unreadable or corrupt while others remain valid, loading skips it and leaves its manifest entry untouched until history is cleared. Anyone with access to the OS account may be able to read it. Signing out on desktop leaves the saved account directory in place. Sign in with the same account to reopen it. Each conversation has an 8 MiB limit and the manifest has a 4 MiB limit. Check the save indicator before closing. If another window wrote a newer version, copy any unsaved work you need and reopen the app.

Kipivo excludes attachment contents, drafts, private agent handles, grants and assembled model prompts. Text pasted into messages or included in replies is visible and can be saved. Turning saving off asks for confirmation before deleting the current account’s or guest’s local copy. Open chats remain in the current window until you switch accounts, reload or close it. Deleting one chat leaves project notes and files intact.

Switching accounts stops the previous foreground agent, closes its terminal tabs and clears drafts, temporary attachments, provider session handles and project grants. Saved queued tasks require review before continuing. A guest chat does not move into a signed-in account. If the desktop starts offline or cannot verify a replacement credential, local chat remains available without loading or saving history. A temporary network failure during a refresh of the same verified session preserves the open workspace. Account separation applies to in-app chat history and the last model selection. It does not encrypt local data or separate OS files, external CLI credentials or the built-in provider settings.

After a reload, choose a saved chat and reselect its original folder to continue. The native picker identifies the project by canonical path. Choosing a different folder opens a separate chat. Reopening starts with read-only permissions. Your next request can include completed exchanges from the restored transcript.

### Add context

- Open **Project details → Project notes** for goals, constraints, decisions and references. Each request in this project includes the notes, even after switching models or assigning a task. Clear the fields to stop including them. Keep secrets out of notes.
- Type `@` at the end of a draft to reference a file by relative path or switch models. The agent needs its own read tool to open a referenced path. Use **Add context** or drop a UTF-8 file to include its text directly. Quote a message to include up to 4,000 characters.
- Attach up to eight items with 12,000 characters of text in total. A Pi model whose catalog advertises images also accepts one pasted screenshot or one PNG, JPEG or WebP image up to 8 MiB. The desktop resizes and re-encodes the image before sending it. Only attach material you can share with the provider.

### Inspect and approve changes

Expand the steps under a message for tool activity, elapsed time and reported outcomes. Consecutive reads, listings and searches collapse into groups. Recognized test, type check and lint commands can supply verification results. Missing or ambiguous outcomes stay unverified. Opening this view never runs a check.

**Project details → Changes** compares the selected Git repository root with HEAD. It includes existing staged, unstaged and untracked changes from any author. Refresh after external edits. Open a file to compare the diff, HEAD version and working copy where available. Large, hidden, binary, linked and some sensitive or generated paths can be omitted. The last turn's checks appear below the files. Built-in model usage also appears in the details panel when available.

In a read-only project, choose **Add context → Request a patch** before sending. The built-in agent, Codex or Pi can return one fenced unified diff per existing text file. Choose **Review proposed edit** to check a diff against the current file. Reject it or edit the patch and refresh the preview. **Apply once…** opens a native confirmation with the target path. Confirming writes that one file without changing the chat grant. Changes to the target, patch or chat invalidate the preview. This flow accepts files up to 512 KiB and patches up to 96 KiB. It excludes renames, creation and deletion. A broad chat write grant still permits ordinary agent edits without per-file review.

### Queue and delegate work

While a reply is running, type a follow-up and press Enter to queue it. **Interrupt and send next** asks the current turn to stop and moves the new message to the front. **Stop reply** also pauses queued work. Open **Activity** to inspect the running turn, resume or cancel work, jump to a failed check, handle a proposal or accept a result. Pending edits hold the queue. A failed turn or failed check pauses it.

Use **New task** to choose a workflow, model, goal and acceptance criteria. Start a single assignment, review local changes, summarize recent work or run **Implement → Review → Verify**. Each role starts a separate agent session. Roles run in order and receive bounded, completed exchanges. Review and verification switch the chat to read-only. The primary model remains selected after handoff. Check reported evidence before accepting a result. A model without shell access can inspect evidence but cannot run a test command. Each role can consume provider quota. Assignments exclude external ACP connections.

For one-time read-only work, choose a future local time or **After the next successful chat reply**. An assigned task cannot trigger another reply rule. The foreground queue has one execution slot and needs this chat to stay open. Switching chats pauses queued work and cancels unsent items with temporary attachments. Restored tasks can only restart in read-only mode. Stopping a workflow step cancels its dependent steps. A reload marks unfinished runs interrupted and holds saved tasks for explicit resumption. Drafts, attachments and pending messages with attachments are temporary. Use a separate background task for work that needs to outlive the chat.

### Run a background task

1. Connect a provider for the built-in agent and select a project folder.
2. Open **Activity → New background task**. Enter a title and a self-contained goal, choose a saved provider and optionally choose a future local start time.
3. Choose **Run in background** or **Schedule task**. You can now switch chats, sign out or quit the app. The worker runs on this computer and needs access to the project and model endpoint.
4. Return to **Activity → Background tasks** to check progress, cancel work or open a task. Expand **Completed and canceled** for older results. Use **Delete task** to remove the saved instruction and result.

The worker uses the built-in read-only agent. It can send the instruction and relevant file contents to the selected provider. It receives no chat context, attachments, terminal session or permission grants. Foreground assignments stay in the chat queue. Background tasks and answers are saved in plaintext independently of chat history. The signed-out desktop and [CLI](./cli.md#run-a-background-task) share guest tasks. Each verified account has its own list. Switching accounts hides the previous list while its background jobs continue.

**Stop service** interrupts running work and preserves queued tasks. If a different workspace has pending work, the service declines to stop. **Start service** restores the queue and saved results after a deliberate stop. A stale service is restarted when the app reconnects. Overdue tasks become eligible immediately. A task interrupted during execution stays visible until you retry or delete it. **Run again** starts a fresh model request and can incur another charge. If the original connection or project has been replaced, create a new task with the current settings.

The service has one execution slot per profile and starts on demand. It installs no system startup item. See [service management](./cli.md#manage-the-service) to run it under a user service manager.

## Choose a model

Open the model name in the composer. Use the left rail to browse a source or favorites. The Pi icon groups all Pi providers. Open **+** to browse one provider. Search across providers by model name, provider or tool. For example, `pi` lists the models configured through Pi, and `pi gemini` narrows them to Gemini. Matching names from different providers show their source. Star a row to save it on this device. While the picker is open, use the arrow keys and Enter or the displayed number shortcut (Command on macOS, Ctrl elsewhere). Escape closes the picker.

Without a saved choice or a built-in provider, the picker starts with visible models from the installed Codex CLI’s bundled catalog. Account access can vary. The picker offers the reasoning levels and Fast mode advertised for that model. Fast uses the priority service tier and can consume more quota. Changing models within a source keeps the conversation and permissions. Switching sources keeps the chat, project, draft and permissions.

Switching alone sends no messages. Your next send automatically shares completed questions and visible replies, which may include code. When you return to a resumable thread, Kipivo supplies only the turns it missed. Other sources receive the available conversation again when they restart. To keep earlier messages private, start a new chat before sending.

The current message, text attachments, project notes and quoted history share a 16,000-character limit. Long conversations use excerpts that prioritize the original task and recent answers. If your message leaves too little room for context, shorten it and send again. A new chat, folder change or reload clears the active agent session. You can return to a conversation from [Projects](#organize-projects-and-chats).

If discovery is unavailable, **Default model** uses the Codex CLI default and **Configured model** uses the Pi default. The external connection manages its own model. Select **+** at the bottom of the source rail, then **Refresh models** after installing a CLI or connecting another provider. Choose a source to browse its models. Refreshing keeps your chat, folder, draft, selected model and permissions. Environment overrides such as `KIPIVO_ACP_BIN` require restarting the app.

## Choose chat permissions

In the desktop app, choose a folder, then open the lock next to Send or **File permissions** in the model picker. Check the project path in the native confirmation dialog before allowing writes. Cancelling keeps the current permissions. Changing permissions keeps the conversation and draft.

- **Read-only** is the default. The built-in agent, Codex and Pi can inspect files and suggest changes. You can return to this mode at any time between replies.
- **Workspace write** lets Codex edit project files and run commands under its `workspace-write` sandbox for this chat. Codex can also allow writes to temporary directories. The built-in agent and Pi can create and edit project files without shell access.
- **Full access** adds the isolated browser to the built-in agent. It allows Codex and Pi to edit files and run commands without a sandbox. Commands can use the network and change or delete files outside the project with your OS permissions.

The built-in agent, Codex and Pi share the same setting across models, providers and replies, including stopped or failed replies. To revoke access, open the permission menu and choose **Read-only**. Choosing or removing a folder, starting a new chat or reloading the window resets the grant to read-only. Choosing a folder starts a new conversation and keeps your draft. Stopping a reply or revoking access does not undo changes already made. The browser preview has no permission selector.

## Use Pi in chat

1. Install the [Pi CLI](https://pi.dev/) and check `pi --version`. This integration was tested with Pi 1.10.0 and 1.11.0. For an npm installation, use `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`.
2. Run `pi` in a terminal. Configure a model provider with `/login` if needed. Open `/model` and press **Ctrl+S** on the model to make it the default for new sessions. You can also use a local model configured in Pi.
3. In the desktop app, open the model picker and choose a model from your configured provider or **Configured model**. Select a trusted folder or start with pasted text. Send a question and a follow-up. Press **Escape** in the editor to stop generation. A confirmed stop keeps the session available for a follow-up.

Choose a Pi model in the picker, then select a level under **Reasoning**. Each model offers its own levels. For example, Google AI Ultra’s Gemini 4 Neon supports **Extra High**, while Gemini 4 Carbon goes up to **High**. **Default** uses the original Pi setting. Your choice applies to follow-ups with that model in the current session. Selecting a different model resets the choice to **Default**.

If Pi only reports whether a model supports reasoning, the picker offers **Low**, **Medium** and **High** for reasoning models. Kipivo checks the applied level with Pi before sending. If the change fails, refresh the model list or choose **Default**, then send again.

Each provider in Pi’s offline model listing appears as a separate source. To use an additional provider, run `pi` in the terminal, use `/login` or configure a [compatible endpoint](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md) in Pi, and refresh the picker. Kipivo leaves credentials and endpoint configuration with Pi.

Pi is available in the desktop selector independently of Codex and ACP. Kipivo looks for `pi` on PATH, in common installation directories including `~/.bun/bin` and the platform’s pnpm directory, and in `~/.pi/agent/bin`. If the desktop launcher cannot find it, set `KIPIVO_PI_BIN` to the absolute executable path in the environment that starts Kipivo. For example, in a shell where `pi` resolves to a file, run `KIPIVO_PI_BIN="$(command -v pi)" pnpm dev:desktop`.

The first message starts one local [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) process. It uses Pi's own authentication. When you choose a specific model, Kipivo waits for Pi to accept it before sending your message. No ACP adapter or open terminal is required. A Pi model with image support also accepts a single [image attachment](#add-context). Run interactive commands such as `/login` in the [terminal](#use-the-local-terminal). If the first message fails because Pi is missing or needs configuration, complete setup, choose **Edit prompt** and send again. Kipivo retries setup only on a new send. If the process disconnects, switch to another source to continue with earlier messages or start a new chat.

The host starts Pi with `--no-session` and enables `read`, `grep`, `find` and `ls` by default. Workspace write adds Kipivo’s project edit and write tools. Full access adds Pi’s built-in edit, write and shell tools instead. Changing permissions closes the old process. Your next send starts a new process with the current permissions and completed chat history. The host disables extension discovery, MCP, skills, prompt templates, themes, automatic context files and trust-gated project configuration. The tool list restricts model actions, but Pi runs with your OS permissions and can read outside the selected folder. Use a trusted Pi installation and configuration.

Kipivo passes `--offline` to suppress startup network activity and automatic helper downloads. Model requests still use the configured provider and can include local files. For content search, make ripgrep (`rg`) available to Pi. File name search requires `fd` or `fdfind`. Pi checks its own `bin` directory and the process PATH. Text chat, file reads and directory listings work without these helpers.

## Use an external ACP agent

To add **External model** to the model picker, set `KIPIVO_ACP_BIN` to the absolute path of a trusted, installed executable in the environment **starting** the desktop app. The program must speak Agent Client Protocol (ACP v1) over newline-delimited JSON on standard input and output with no additional arguments. Configure authentication and any required flags outside Kipivo. Other CLIs need an ACP adapter unless Kipivo supports their protocol directly.

```sh
KIPIVO_ACP_BIN=/absolute/path/to/agent-acp pnpm dev:desktop
```

Choose **External model** in the model picker. The first message starts the program. Follow-ups share one session. Switching sources closes the connection and keeps the chat. Choosing a different folder clears the conversation and keeps the draft. Cancelling the folder picker keeps the current session. Only the ACP option requires this path. Browser previews omit the entire selector.

The external executable runs with its own permissions and can read or modify local files, inherit the native environment and contact its model service. Only configure a program you trust. The ACP client advertises no filesystem or terminal capabilities, supplies no MCP servers and declines agent requests for permission. These limits apply to operations requested through the client. They do not sandbox the executable itself.

The trusted desktop WebView receives raw process output, session identifiers and the working directory needed by ACP. The [TypeScript client](../apps/desktop/src/lib/agent/acp.ts) handles the handshake, permission responses and message filtering. React receives public step summaries, status and assistant text. The native host chooses the executable and working directory and validates the size and framing of writes. It cannot enforce which protocol methods a compromised WebView might send to the configured executable. Keep remote scripts and untrusted HTML out of the desktop app.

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

Commit the [chat bindings](../apps/desktop/src/lib/chat.bindings.gen.ts), [window bindings](../apps/desktop/src/lib/webview.bindings.gen.ts), [terminal bindings](../apps/desktop/src/lib/terminal.bindings.gen.ts) and [account bindings](../apps/desktop/src/lib/account.bindings.gen.ts) with the Rust change. Browser and TypeScript builds use the checked-in files without a Rust toolchain. Only the [chat transport](../apps/desktop/src/lib/agent/transport.ts), [window adapter](../apps/desktop/src/lib/agent/settings.ts), [terminal adapter](../apps/desktop/src/lib/terminal.ts) and [credential adapter](../apps/desktop/src/lib/account/storage.ts) import their respective command groups. The TypeScript providers parse stdout lines and emit only [client events](../packages/client/src/agent.ts).

Keep the [wire examples](../apps/desktop/contracts/ipc.json) in sync with public inputs, results and errors. The adapter tests exercise the examples against a simulated host. The native checks run the registered handlers in Tauri's mock runtime and compare freshly generated files with the checked-in copies. A missing or stale file fails CI without rewriting the source tree.

## Sign in through the browser

1. Start `pnpm dev:web` and `pnpm dev:desktop` in separate terminals. Choose **Sign in** beside the appearance controls.
2. Sign in or create an account in the system browser. If it does not open, visit the address shown in the app and enter the eight-character code.
3. Check the account email and compare the code with your own desktop window. Choose **Codes match, sign in** only if both are correct. Decline unexpected requests. Return to the desktop app and allow a few seconds for the account to appear.

Each code lasts ten minutes. The desktop retries automatically if the connection drops or the server asks it to slow down. While **Cancel sign-in** is available, press **Esc** or choose that button to cancel and continue editing. Cancellation preserves any established session. During **Finishing sign-in**, the app waits for the operating system to confirm the save. Wait for the result, then sign out if needed. If you decline or the code expires before this step, start again from the app.

New desktop sessions appear as **Kipivo Desktop** in the web account's device list. The name identifies the client software. Check the session time before revoking a session if you use several computers.

### Desktop session files

The native app saves the desktop bearer token in an **unencrypted local file**. Keep these files private. Never copy them into a project, logs or a bug report. Each web origin has its own file. The application ID selects the profile even when both builds use the same website.

| App                                | Session directory         | Example file                      |
| ---------------------------------- | ------------------------- | --------------------------------- |
| Kipivo Dev, including packaged Dev | `~/.kipivo-dev/sessions/` | `http-127.0.0.1-3100.token`       |
| Kipivo                             | `~/.kipivo/sessions/`     | `https-app.example.com-443.token` |

`~` is the current user's home directory, including on Windows. On macOS and Linux, Kipivo creates private directories (`0700`) and files (`0600`). It leaves other files in an existing profile alone. Sign in once after switching from the system credential store or an earlier data directory. Kipivo does not copy those credentials. Revoke old desktop sessions from the web account if needed.

Kipivo checks the saved session at startup and when you return to the window, with at least 30 seconds between automatic checks. Only confirmed saves can restore a session. A new host discards unfinished saves. If storage is inaccessible, fix the permissions and select your account to retry. **Continue sign-in** also allows a temporary session in WebView memory without overwriting an unreadable file. Reloading or quitting clears that temporary session.

Choose your account and **Sign out of desktop** to remove the matching file and request server revocation. If another instance switched accounts, Kipivo refreshes the displayed account and leaves the replacement intact. If local deletion fails, restore access and sign out again. If the server cannot confirm revocation after local deletion, revoke the device from your web account. The browser, other environments and local agents keep their own sessions.

For a disposable test, keep `pnpm dev:web` running while restarting `pnpm dev:desktop`. Restarting an API backed by in-memory PGlite discards its accounts and sessions. For longer tests, use a [persistent development database](./database.md).

Only a debug Dev host connected to a loopback website accepts `KIPIVO_DEV_TOKEN_STORE` overrides. Use `keyring` to test the system store or `temporary` for a file removed on process exit. The default is `file`. Packaged apps always use the session directories above.

### Configure the web origin

Set `KIPIVO_WEB_URL` in the environment that starts or builds the native app. Use the public origin from `BETTER_AUTH_URL`, with no credentials, path, query or fragment. Dev defaults to `http://127.0.0.1:3100` and accepts HTTP only for loopback. Prod requires an explicit HTTPS origin. A build without a valid origin keeps local chat available and reports the missing configuration when you select **Sign in**.

```sh
KIPIVO_WEB_URL=http://127.0.0.1:3200 pnpm dev:desktop
KIPIVO_WEB_URL=https://app.example.com pnpm build:desktop:prod
```

The WebView calls the public web origin through Better Auth with cookies omitted. The API allows the bundled origins `tauri://localhost` and `http://tauri.localhost`. The Vite origin `http://127.0.0.1:1420` is supported with a loopback website. For a remote website use a bundled build. Proxies must forward `OPTIONS`, `Origin`, preflight headers and `Authorization`.

Set the public `KIPIVO_WEB_URL` repository variable for the Desktop workflow. Changing the origin requires a rebuild. Keep database credentials and the Better Auth secret on the API server. When upgrading an existing database, apply the [device authorization migration](./database.md#use-an-existing-postgresql-server) before enabling desktop sign-in.

## Recover a chat

**New chat** opens a blank draft in the visible folder. Reloading starts a clean session without a selected folder. Only [saved chats](#organize-projects-and-chats) survive reload. You can type while the host resets. The editor keeps those edits and enables sending once the host confirms the reset. If a previous reply is still running, select **Stop previous reply and retry** to cancel it and finish opening a clean chat.

Stopping targets the active reply. If the agent already finished and the final message is still in transit, the completed reply appears in the transcript. A confirmed cancellation shows **Stopped**.

## Understand the trust boundary

- The native picker chooses the directory. Without a project, the CLI starts in a scratch folder under the local application data directory. The working directory gives the CLI context. Read-only mode does not confine reads to that folder.
- The default adapter uses [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive/) with the [selected sandbox profile](#choose-chat-permissions) on every turn, including follow-ups. It ignores user configuration and rule files, retains CLI authentication, and supplies the prompt through standard input. The scoped project inspector has no general shell or unrestricted filesystem command.
- The main WebView can start a local shell and send arbitrary keystrokes. Treat code running there as trusted local code. Keep untrusted scripts, HTML and remote navigation out of the window. Terminal output cannot invoke the opener or request clipboard access through escape sequences.
- The configured model service receives prompts and may receive local file contents. Only use projects whose contents you can share. Kipivo keeps the transcript in memory unless you turn on [local saving](#organize-projects-and-chats). Pi chat uses an in-memory session. Codex and external agents can persist their own session files for follow-ups. Resetting the visible chat does not delete those files.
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

Run `pnpm check:desktop`, then build the desired environment. Use `pnpm build:desktop:dev --ci --bundles app` for an application-only build on macOS.

The [runtime packager](../apps/desktop/scripts/node-runtime.mjs) downloads the official Node.js archive for the Rust target and verifies its pinned SHA-256 digest. It supports macOS, GNU/Linux and Windows on x64 and ARM64, plus x64 musl and universal macOS. Unsupported targets fail the build. For offline packaging, put the matching archive in `apps/desktop/src-tauri/.cache/node/` before building. Cached archives are verified on every build. Update the version and digests together with [mise.toml](../mise.toml).

Tauri installs `kipivo-dev-node` or `kipivo-node` beside the application executable (with `.exe` on Windows). The runtime is private to the app. Startup requires no download or PATH changes. The macOS build keeps the hardened runtime enabled and grants [JIT compilation](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.allow-jit) so V8 can run JavaScript and WebAssembly.

The [tool packager](../apps/desktop/scripts/tool-runtime.mjs) verifies [pinned releases](../apps/desktop/scripts/tool-releases.json) of ripgrep and agent-browser before launching from source or packaging. Cache the corresponding release artifacts and the matching agent-browser npm archive under `apps/desktop/src-tauri/.cache/tools/` for offline builds. Each installer ships private copies of the executables alongside Node.js. Windows on ARM64 uses native ripgrep and the Windows x64 agent-browser build under emulation. The local Chrome or Chromium installation supplies the browser engine.

The desktop executable embeds the Node.js, ripgrep, agent-browser and bundled axe-core notices. The build removes the temporary copies. Use `--third-party-notices` to read all of them or `--node-license` for only the Node.js notices. Both options print to standard output and exit before opening a window or loading a profile. On macOS, run `/Applications/Kipivo.app/Contents/MacOS/kipivo-desktop --third-party-notices | less`. On Windows, pipe the output to `more` in PowerShell.

For a native release build, run `node apps/desktop/scripts/desktop.mjs verify dev` or `verify prod`. The check compares the Node.js notice byte for byte with the pinned archive's `LICENSE` and runs the built agent's settings command with an empty PATH and a disposable profile. It also checks both tool versions and embedded notice entries. It uses the signed executables in the macOS app (build with `--bundles app,dmg` to keep the app), or the staged executables on Windows and Linux. Also verify provider configuration and chat after installation.

The [Desktop workflow](../.github/workflows/desktop.yml) runs native checks on Windows for pushes and relevant pull requests. For a manual check, select **Actions → Desktop → Run workflow** and choose `windows` (default), `macos`, `linux` or `all`. Leave **Build and upload installers** unchecked to run only the checks. Select it and choose `dev` or `prod` to build and upload the Windows NSIS installer, macOS DMG or Debian package for each selected platform after its checks pass.

Local macOS bundles use [ad-hoc signing](https://v2.tauri.app/distribute/sign/macos/). Public distribution requires the appropriate platform signing credentials and Apple notarization. The workflow stores test artifacts without publishing a release.

Launch the bundle with Vite stopped. Check folder selection, a follow-up, cancellation and a new chat. `pnpm test:e2e` uses a simulated native bridge. `pnpm test:agent` runs two live model requests against a temporary TypeScript file, checks that the session continues and verifies the fixture stayed unchanged. It requires an authenticated CLI and is excluded from normal CI.
