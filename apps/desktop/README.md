# Kipivo Desktop

Run the [Web and API servers](../web/README.md) first. The app opens its sign-in page in the system browser. Use the macOS bundle to test the `kipivo://` callback through Launch Services.

```sh
bun --filter @kipivo/desktop tauri build --debug --bundles app
open apps/desktop/src-tauri/target/debug/bundle/macos/Kipivo.app
```

Set the build-time `KIPIVO_DESKTOP_API_URL` to the Web and API public origin when building for another environment. The default is `http://127.0.0.1:5173`. On the sign-in screen, open **Self-hosted control plane** to enter a self-hosted origin and select **Save and restart**. Use HTTPS for non-loopback addresses. Desktop stores the user session in the system keychain and scopes its native HTTP transport to the active origin's RPC and SSE routes.

After browser sign-in, the app reuses a daemon holding `daemon.lock` or starts the bundled runner. It registers this machine only when local credentials are absent. On macOS and Linux, open **Projects**, choose **Bind local repository**, and select the root of a Git checkout with an `origin` remote. You can also run `kipivo link` from the checkout. Closing the window keeps the app in the tray. `Cmd+Shift+K` on macOS or `Ctrl+Shift+K` on Linux brings the window forward. The local daemon can keep running when the desktop app quits.

## Routes and build output

Desktop uses TanStack Start SPA mode. Its root opens `/console`, and workspace pages live under `/console/workspaces/$workspaceId/...`. Legacy workspace URLs redirect to the same pages. Its `src/routes/` tree mirrors Web's workspace, project, task, run history, and runner routes. `src/routes/(auth)/route.tsx` defines the sign-in layout, and `src/routes/(console)/console/route.tsx` defines the workspace layout and its session gate. The group names do not appear in URLs. The Vite plugin updates the checked-in `src/routeTree.gen.ts` on dev and build. The native sign-in screen opens Web in the system browser, where Web serves `/desktop-sign-in`.

Tauri bundles `dist/client`, starting at `index.html`. The build extracts Start's inline bootstrap into local assets and verifies the entry point, stylesheet, and preload paths under the existing `script-src 'self'` policy. Native session, HTTP, and runner calls start after client hydration.

## Build icons

`bun --filter @kipivo/desktop tauri` and the desktop release workflow automatically select the app icon and tray tooltip by build channel without changing the product name or bundle identifier:

- `dev` / `--debug` builds use `src-tauri/icons/icon-dev.png` (`DEV` badge, tray tooltip `Kipivo (Dev)`).
- Release builds whose version includes a prerelease suffix (for example `0.0.1-alpha.1` or `0.1.0-beta.1`) use `src-tauri/icons/icon-beta.png` (`BETA` badge, tray tooltip `Kipivo (Beta)`).
- Stable release builds use `src-tauri/icons/icon.png` (tray tooltip `Kipivo`).

Set `KIPIVO_DESKTOP_ICON_CHANNEL=dev|beta|release` to override automatic icon selection locally.

For isolated macOS verification, launch a debug bundle with a temporary `KIPIVO_HOME` and the local mock executor. Use the same `KIPIVO_HOME` when linking the test repository.

```sh
kipivo_test_home=$(mktemp -d)
open --env "KIPIVO_HOME=$kipivo_test_home" --env KIPIVO_EXECUTOR=mock \
  apps/desktop/src-tauri/target/debug/bundle/macos/Kipivo.app
```

Linux builds require the Tauri GTK, WebKitGTK, and tray dependencies, plus D-Bus development files and a running Secret Service for keychain integration.
