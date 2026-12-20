---
name: kipivo-desktop
description: Develop or troubleshoot Kipivo's Tauri desktop window, native commands, local Codex process, streaming events, React interface, and platform packaging. Use for native and browser differences or startup failures.
---

# Kipivo desktop

## Choose the right surface

- Run `pnpm dev:desktop-ui` for layout, keyboard navigation, and theme changes. Run `pnpm dev:desktop` to exercise Tauri. Stop the preview first because Tauri starts the same Vite server.
- Keep native calls behind a client-side `isTauri()` check in `apps/desktop/src`. In the browser, explain when a feature requires the desktop app. Share components and theme tokens through `@kipivo/ui`. Pass actions into shared components as callbacks.
- Reuse the source artwork and platform icons in [assets/brand](../../../assets/brand). Verify the window at its minimum size and with light, dark, and system themes.

## Trace a native operation

1. Check the TypeScript invocation, the registered command in [the Tauri host](../../../apps/desktop/src-tauri/src), and the [window capabilities](../../../apps/desktop/src-tauri/capabilities). Validate input and the selected directory on the Rust side. Expose a specific action and keep filesystem and process access out of the WebView.
2. Keep Codex process management and stream parsing in `crates/agent`. Use a fixed executable and argument list with the intended read-only policy. Keep prompts out of process arguments and logs. Leave CLI credentials in the native environment. For launch failures, compare the app's search path with the terminal and check any `KIPIVO_CODEX_BIN` override.
3. When changing an event, update [the Rust protocol](../../../crates/agent/src/protocol.rs), [the TypeScript transcript reducer](../../../packages/client/src/agent.ts), and their tests together. The Rust host owns the working directory and thread identifier. Keep only public events and visible messages in the page.
4. Exercise success, failure, and interruption using test data. Verify the next request starts cleanly and late stream events cannot overwrite a newer conversation. Run `pnpm --filter @kipivo/client test` for transcript behavior. The opt-in `pnpm test:agent` uses an authenticated CLI and makes two live model requests against a synthetic project. Keep routine CI checks offline.

## Verify a bundle

Keep desktop automation and its tests in [apps/desktop/scripts](../../../apps/desktop/scripts/). Run `pnpm --filter desktop test` after changing the desktop wrapper. Check both `pnpm build:desktop:dev` and `pnpm build:desktop:prod` when changing application identity. Verify that both installers survive a sequential build and that the installed apps use [distinct names and identifiers](../../../docs/desktop.md#desktop-environments).

Run `pnpm check:desktop` for Rust formatting, Clippy, and tests. Run `pnpm build:desktop-ui` to verify the frontend alone, then `pnpm build:desktop` for a native package. If a packaged window is blank, compare `frontendDist` in [tauri.conf.json](../../../apps/desktop/src-tauri/tauri.conf.json) with the generated assets. Stop Vite and launch the package directly. Check that the shell opens without the API, local development servers, or remote assets.
