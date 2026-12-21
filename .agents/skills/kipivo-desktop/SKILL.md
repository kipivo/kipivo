---
name: kipivo-desktop
description: Develop or troubleshoot Kipivo's Tauri desktop window, native commands, local Codex process, streaming events, React interface, and platform packaging. Use for native and browser differences or startup failures.
---

# Kipivo desktop

## Choose the right surface

- Run `pnpm dev:desktop-ui` for draft preview or `pnpm dev:desktop-web` for [local browser development](../../../docs/desktop.md#develop-in-a-browser) with real device approval, a disposable database and simulated chat. Use `pnpm --filter desktop test:web` to check that flow. Run `pnpm dev:desktop` to exercise Tauri. Stop the previous command first because these modes share port 1420.
- Keep Tauri imports in [desktop adapters](../../../apps/desktop/src/lib). Use the shared runtime check before native calls. Compose account and chat in the React entry. In the browser, explain when a feature requires the desktop app. Share components and theme tokens through `@kipivo/ui`. Pass actions into shared components as callbacks.
- Reuse the source artwork and platform icons in [assets/brand](../../../assets/brand). Verify the window at its minimum size and with light, dark, and system themes.

## Trace account access

- Follow the [account adapter](../../../apps/desktop/src/lib/account.ts) into the [Better Auth device client](../../../apps/desktop/src/lib/account/device.ts). The system browser handles confirmation. Keep authentication requests cookie-free and send bearer credentials only for session checks and sign-out.
- Check the [WebView policy](../../../apps/desktop/src-tauri/src/webview.rs) and [API origin checks](../../../apps/api/src/desktop.ts) together. Limit the opener to the configured verification page. Keep credentials inside the account adapter and [native store](../../../apps/desktop/src-tauri/src/account.rs). Verify cancellation during a pending save, reload before confirmation, late authorization, unavailable storage, restore and sign-out after an account switch with disposable accounts.
- For a local test without a usable keyring, run `KIPIVO_DEV_TOKEN_STORE=temporary pnpm dev:desktop` with a loopback website and disposable credentials. Reload to test restoration, sign out to revoke the session, and stop the native process to release the temporary file.

## Trace a native operation

1. Check the [registered command](../../../apps/desktop/src-tauri/src/main.rs), its generated call in the chat or credential adapter, and the [window capabilities](../../../apps/desktop/src-tauri/capabilities). Validate input and the selected directory on the Rust side. Expose a specific action and keep filesystem and process access out of the WebView.
2. Keep conversation state and cancellation in the [native session](../../../apps/desktop/src-tauri/src/chat/session.rs). Keep Codex process management and stream parsing behind the [provider interface](../../../crates/agent/src/lib.rs). Use a fixed executable and argument list with the intended read-only policy. Keep prompts out of process arguments and logs. Leave CLI credentials in the native environment. For launch failures, compare the app's search path with the terminal and check any `KIPIVO_CODEX_BIN` override.
3. After changing a command, error or [Rust event](../../../crates/agent/src/protocol.rs), run `pnpm --filter desktop generate` and commit [both command groups and the shared event type](../../../docs/desktop.md#generate-ipc-bindings). Update [the IPC examples](../../../apps/desktop/contracts/ipc.json), affected adapters, [the transcript reducer](../../../packages/client/src/agent.ts) and their tests together. The Rust host owns the working directory and thread identifier. Keep only public events and visible messages in the page.
4. Exercise success, failure, and interruption using test data. Verify the next request starts cleanly and late stream events cannot overwrite a newer conversation. Run `pnpm --filter @kipivo/client test` for transcript behavior. The opt-in `pnpm test:agent` uses an authenticated CLI and makes two live model requests against a synthetic project. Keep routine CI checks offline.

## Verify a bundle

Keep desktop automation and its tests in [apps/desktop/scripts](../../../apps/desktop/scripts/). Run `pnpm --filter desktop test` after changing the desktop wrapper. Check both `pnpm build:desktop:dev` and `pnpm build:desktop:prod` when changing application identity. Verify that both installers survive a sequential build and that the installed apps use [distinct names and identifiers](../../../docs/desktop.md#desktop-environments).

Run `pnpm check:desktop` for Cargo dependency checks, Rust formatting, Clippy, and tests. Run `pnpm build:desktop-ui` to verify the frontend alone, then `pnpm build:desktop` for a native package. If a packaged window is blank, compare `frontendDist` in [tauri.conf.json](../../../apps/desktop/src-tauri/tauri.conf.json) with the generated assets. Stop Vite and launch the package directly. Check that the shell opens without the API, local development servers, or remote assets.
