# Kipivo Desktop

Run the [Web and API servers](../web/README.md) first. The app opens its sign-in page in the system browser. Use the macOS bundle to test the `kipivo://` callback through Launch Services.

```sh
bun --filter @kipivo/desktop tauri build --debug --bundles app
open apps/desktop/src-tauri/target/debug/bundle/macos/Kipivo.app
```

Set the build-time `KIPIVO_DESKTOP_API_URL` to the Web and API public origin when building for another environment. The default is `http://127.0.0.1:5173`. Desktop stores the user session in the system keychain and scopes its native HTTP transport to that origin's RPC and SSE routes.

After browser sign-in, the app reuses a daemon holding `daemon.lock` or starts the bundled runner. It registers this machine only when local credentials are absent. Use `kipivo link` from a Git checkout to bind it to the runner. Closing the window keeps the app in the tray. `Cmd+Shift+K` on macOS or `Ctrl+Shift+K` on Linux brings the window forward. The local daemon can keep running when the desktop app quits.

For isolated macOS verification, launch a debug bundle with a temporary `KIPIVO_HOME` and the local mock executor. Use the same `KIPIVO_HOME` when linking the test repository.

```sh
kipivo_test_home=$(mktemp -d)
open --env "KIPIVO_HOME=$kipivo_test_home" --env KIPIVO_EXECUTOR=mock \
  apps/desktop/src-tauri/target/debug/bundle/macos/Kipivo.app
```

Linux builds require the Tauri GTK, WebKitGTK, and tray dependencies, plus D-Bus development files and a running Secret Service for keychain integration.
