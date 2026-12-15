# Desktop application

## Current shell

The [Go entry point](../apps/desktop/main.go) opens `/` and binds desktop, conversation, provider, Bot, permissions, schedule and account services. The [home view](../apps/desktop/src/features/home/home-view.tsx) shows build details and conversations under MyGo. Both the browser and desktop expose the [account screen](../apps/desktop/src/features/auth/auth-view.tsx). The [generated client](../apps/desktop/src/mygo.gen.ts) defines native operations.

| Surface            | How to open it from the repository root                                    | What to verify                                                                               |
| ------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Browser            | `bun run dev:web`                                                          | The preview renders without MyGo. No native calls during prerender or module initialization. |
| Native development | `bun run dev`                                                              | The window shows build information from Go. Check system, light and dark themes.             |
| Packaged app       | `bun run build`, stop Vite, launch the Kipivo app in `apps/desktop/build/` | The shell loads local HTML, scripts, styles and logo without a network connection or API.    |

Run the two development modes separately. Both use the fixed Web port 5173, as does Vite preview. Vite rejects a busy port and conflicting `--port` values. The [launcher](../apps/desktop/scripts/dev.ts) starts MyGo after Vite acquires its own listener. The packaged UI uses embedded files from `dist/client`. [Vite](../apps/desktop/vite.config.ts) prerenders `/` and `/login`. Test direct opens and reloads for both routes with Vite stopped.

The [session gate](../apps/desktop/src/features/auth/session-gate.tsx) checks the session before mounting the workspace. The host configures the account origin through `KIPIVO_ACCOUNT_URL`. A cold start without a verified session opens `/login`. A verified session is required after registration or password login. When the API enables email verification, enter the code and sign in before opening a workspace. Logout, expiry and confirmed revocation hide the workspace. Check on focus, reconnect and once per minute while visible. Settings remain available at `/login` for an already verified user. Each account and service origin has a [separate workspace](adr/0007-account-workspaces.md). Sign-out stops its scheduler and drains active runs. Closing just the window keeps scheduled work alive while the process runs.

Check the [native and document themes](design-system.md#first-paint) separately during startup.

For the current shell, follow [E01–E04](e2e/foundation.md#e01-browser-home) and record each surface independently. The [interaction catalog](interactions.md) defines the user actions, keyboard behavior and recovery states for this shell and future features.

## Development launcher

The [Bun launcher](../apps/desktop/scripts/dev.ts) owns the Vite server for native development. Verify this sequence for R6.

1. Read the credential store from [`kipivo.dev.yaml`](../kipivo.dev.yaml) and pass the selection to both Vite and MyGo. Read the loopback origin from [mygo.json](../apps/desktop/mygo.json). Start Vite with the existing project config and strict port. Wait for the server's own listen operation to succeed and check its bound address and port.
2. Only then start `go tool mygo dev -skip-dev-command` in the desktop directory. The pinned MyGo CLI can reuse the running frontend without spawning a second Vite instance. Preserve binding generation, rebuilds and terminal input.
3. On a bind failure, report the configured origin, exit nonzero and leave the existing process alone. If MyGo fails to start or exits, close the owned Vite instance. If the listener dies unexpectedly, stop the native session before a reload can reach another server. Interrupts must clean up both children or handles.

The [E07 matrix](e2e/foundation.md#e07-launcher-matrix) includes a responding HTTP fixture, concurrent launches and shutdown. Keep the launcher out of the packaged application.

## Prerender and public preview

**R7 candidate check.** TanStack Start renders the home and login pages through an internal Vite preview on an ephemeral port. Keep the [desktop config](../apps/desktop/vite.config.ts) exception scoped to that internal preview. Pin `preview.host` to `127.0.0.1` alongside `server.host` so Vite preview binds IPv4 loopback deterministically rather than falling back to `localhost` (which can resolve to `::1` on macOS and bypass IPv4 busy-port checks). Ordinary dev and preview calls still reject port zero and other overrides. Keep the shared [guard](../tools/vite-port.ts) strict for both apps.

Check the [candidate snapshot](verification.md#candidate-snapshot) before relying on a successful local build. The staged version at review time lacked the exception. A passing browser launch alone cannot verify prerendering.

## Proposed chat experience

Start with the static home shell. Keep the selected conversation ID in route search state or an app-owned selection. Resolve the ID against the local store on launch. A missing or deleted ID should open the conversation list. Keep prompts, file paths, API keys and access tokens out of URLs.

| User action                   | Expected behavior                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Open without an account       | Show the login form. Keep conversation, provider, Bot and schedule controls unavailable.                              |
| Send                          | Preserve draft input until Go accepts it. Reuse the client request ID if the acknowledgement is lost.                 |
| Switch conversations          | Detach the old watcher and ignore late callbacks. Show each active conversation's progress independently.             |
| Refresh                       | Load the saved snapshot and resume watching. Preserve any pending approval with its original deadline.                |
| Stop                          | Show that cancellation is pending until Go confirms the outcome. Keep saved partial text.                             |
| Regenerate with another model | Create a sibling answer from the original input. Preserve prior versions and validate the new model's limits.         |
| Select an answer              | Restore its [branch](conversations.md) and saved selection without provider traffic. A follow-up uses only that path. |
| Edit an earlier question      | Keep the original and its descendants. Fork a new path only on explicit send.                                         |
| Select a provider             | Show [model capabilities](providers.md) and explain incompatible attachments, tools or options before sending.        |
| Lose network connectivity     | Keep local navigation and reading available. Explain which remote action failed and offer an explicit retry.          |

### Timeline and composer

- Show the selected path, with each question followed by its selected answer and associated run. Append tool calls in first-seen order. Replace pending entries in place when results arrive. Collapse verbose output behind an accessible detail control.
- Render approval requests inline with the action. Keep the current permission mode near the composer and make the selected scope explicit. See [tool permissions](permissions.md).
- Follow the latest update while the reader is at the end. If the reader scrolls up, preserve their position and offer a jump to new activity.
- Place copy, source inspection, local edit and model retry in one compact row below the answer. Give every icon an accessible name and keyboard focus. Hide unavailable actions.
- Test a narrow window at the current minimum of 480 × 440, long URLs, multiple pending calls, keyboard navigation, and theme changes. Keep the stop action reachable while streaming.

Use the [design system](design-system.md#conversation-layout) for keyboard behavior and version controls. Show [first-text and total time](observability.md#run-measurements) when available. Use [safe recovery actions](errors.md) for user-visible failures.

## Adding a native operation

Keep the service method small and validate inputs in Go. Return typed results with stable IDs and useful, redacted failures. Avoid generic execution or unrestricted filesystem bridges. Add Go tests for invalid input and permission failures alongside the happy path.

Run `bun run generate` from the root after a binding change. Review the generated argument order, optional fields and return types. Call through the generated client from a desktop feature, handle the browser fallback, and detach subscriptions on unmount. The [run lifecycle](runtime.md) describes when detach and cancellation differ.

For route changes run `bun run build:web` and check the generated routes and output assets. Verify the applicable surfaces above and follow the [release checks](verification.md#current-checks).
