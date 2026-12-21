---
name: kipivo-desktop
description: Develop or troubleshoot Kipivo's Tauri desktop window, native commands, local Codex, Pi and ACP agents, streaming events, React interface, and platform packaging. Use for native and browser differences or startup failures.
---

# Kipivo desktop

## Choose the right surface

- Run `pnpm dev:desktop-ui` for draft preview or `pnpm dev:desktop-web` for [local browser development](../../../docs/desktop.md#develop-in-a-browser) with real device approval, a disposable database and simulated chat. Use `pnpm --filter desktop test:web` to check that flow. Run `pnpm dev:desktop` to exercise Tauri. Stop the previous command first because these modes share port 1420.
- Keep Tauri imports in [desktop adapters](../../../apps/desktop/src/lib). Use the shared runtime check before native calls. Compose account, terminal and chat in the React entry. In the browser, explain when a feature requires the desktop app. Share components and theme tokens through `@kipivo/ui`. Pass actions into shared components as callbacks.
- Reuse the source artwork and platform icons in [assets/brand](../../../assets/brand). Verify the window at its minimum size and with light, dark, and system themes.

## Trace account access

- Follow the [account adapter](../../../apps/desktop/src/lib/account.ts) into the [Better Auth device client](../../../apps/desktop/src/lib/account/device.ts). The system browser handles confirmation. Keep authentication requests cookie-free and send bearer credentials only for session checks and sign-out.
- Check the [WebView policy](../../../apps/desktop/src-tauri/src/webview.rs) and [API origin checks](../../../apps/api/src/desktop.ts) together. Limit the opener to the configured verification page. Keep credentials inside the account adapter and [native store](../../../apps/desktop/src-tauri/src/account.rs). Verify cancellation during a pending save, reload before confirmation, late authorization, unavailable storage, restore and sign-out after an account switch with disposable accounts.
- For a local test without a usable keyring, run `KIPIVO_DEV_TOKEN_STORE=temporary pnpm dev:desktop` with a loopback website and disposable credentials. Reload to test restoration, sign out to revoke the session, and stop the native process to release the temporary file.

## Trace a native operation

1. Check the [registered command](../../../apps/desktop/src-tauri/src/main.rs), its generated call in the corresponding adapter, and the [window capabilities](../../../apps/desktop/src-tauri/capabilities). Validate input and the selected directory on the Rust side. Expose a specific action and keep filesystem and process access out of the WebView.
2. Keep conversation state and cancellation policy in the [TypeScript session](../../../apps/desktop/src/lib/agent/session.ts). Trace [Codex output and resume IDs](../../../apps/desktop/src/lib/agent/codex.ts), [Pi RPC](../../../apps/desktop/src/lib/agent/pi.ts) and the [ACP client](../../../apps/desktop/src/lib/agent/acp.ts) through the [restricted transport](../../../apps/desktop/src/lib/agent/transport.ts). The [native session](../../../apps/desktop/src-tauri/src/chat/session.rs) holds the directory and process slot. Keep protocol decoding, permission responses and private session IDs in TypeScript. Keep fixed launches, process cleanup and bounded stdio in the [agent crate](../../../crates/agent/src/lib.rs). Keep prompts out of process arguments and logs. Preserve Codex read-only flags and [Pi’s fixed read tools](../../../docs/desktop.md#use-pi-in-chat). For Pi, wait for `agent_settled` across retries and tool calls. For launch failures, check `KIPIVO_CODEX_BIN`, `KIPIVO_PI_BIN` or the optional absolute `KIPIVO_ACP_BIN` in the native environment. [External agents](../../../docs/desktop.md#use-an-external-acp-agent) use their own permissions.
3. After changing a command, error or [Rust frame](../../../crates/agent/src/lib.rs), run `pnpm --filter desktop generate` and commit [all command groups](../../../docs/desktop.md#generate-ipc-bindings). Update [the IPC examples](../../../apps/desktop/contracts/ipc.json), affected adapters and their tests together. Keep presentation events in the [transcript reducer](../../../packages/client/src/agent.ts). Raw stdout, session IDs and the external working directory enter the trusted WebView. Keep them inside the agent adapter and out of React, storage and logs. Never expose the terminal to an agent or let the renderer choose a launch executable or working directory.
4. Keep the [user terminal](../../../docs/desktop.md#use-the-local-terminal) independent of provider transports. The [terminal adapter](../../../apps/desktop/src/lib/terminal.ts) paces raw byte traffic. The [host](../../../apps/desktop/src-tauri/src/terminal.rs) owns tabs and the [PTY module](../../../crates/agent/src/pty.rs) owns shells. Verify read, write, resize, interruption, reload and close with a disposable directory. Never log terminal input or output.
5. Exercise success, failure, and interruption using test data. Verify the next request starts cleanly and late stream events cannot overwrite a newer conversation. Run `pnpm --filter @kipivo/client test` for transcript behavior. The opt-in `pnpm test:agent` uses an authenticated CLI and makes two live model requests against a synthetic project. Keep routine CI checks offline.

## Verify a bundle

Keep desktop automation and its tests in [apps/desktop/scripts](../../../apps/desktop/scripts/). Run `pnpm --filter desktop test` after changing the desktop wrapper. Check both `pnpm build:desktop:dev` and `pnpm build:desktop:prod` when changing application identity. Verify that both installers survive a sequential build and that the installed apps use [distinct names and identifiers](../../../docs/desktop.md#desktop-environments).

Run `pnpm check:desktop` for Cargo dependency checks, Rust formatting, Clippy, and tests. Run `pnpm build:desktop-ui` to verify the frontend alone, then `pnpm build:desktop` for a native package. If a packaged window is blank, compare `frontendDist` in [tauri.conf.json](../../../apps/desktop/src-tauri/tauri.conf.json) with the generated assets. Stop Vite and launch the package directly. Check that the shell opens without the API, local development servers, or remote assets.
