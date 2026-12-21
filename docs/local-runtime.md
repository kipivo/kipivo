# Local runtime design

The desktop app remains a single Tauri application. The host runs one local conversation and can start without the web app, the account API, or a background service. The installed Codex CLI uses its own login and may contact its model provider. A browser preview has no local execution capability.

## Current ownership

```mermaid
flowchart LR
    Root["Desktop React entry"] --> Chat["Chat view and hook"]
    Root --> Account["Account view and hook"]
    Chat --> Transcript["Client transcript reducer"]
    Chat --> AgentIPC["Chat IPC adapter"]
    Account --> Login["TypeScript account controller"]
    AgentIPC -->|Tauri| Commands["Chat commands and picker"]
    Commands --> Session["In-memory session"]
    Session --> Provider["Provider"]
    Provider --> Codex["Read-only Codex adapter"]
    Login --> Client["Better Auth client"]
    Client -->|HTTP| Web["Web proxy and account API"]
    Login -->|Scoped opener| Browser["System browser"]
    Browser -->|Approve or deny| Web
    Login -->|Token IPC| OS["Native credential store"]
```

Arrows show the path of a request. The [native entry](../apps/desktop/src-tauri/src/main.rs) supplies Codex to the session and registers the commands. The session depends on the provider interface. The agent crate has no dependency on the host.

| Boundary                                                                                                                        | Owns                                                                                                                              | Keeps private                                                          |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [React entry](../apps/desktop/src/main.tsx) and [features](../apps/desktop/src/features)                                        | Compose the account control into the chat layout. Views render state. Hooks coordinate user actions, lifecycle and stale replies. | Draft, focus and dialog state                                          |
| [Client reducer](../packages/client/src/agent.ts)                                                                               | The visible transcript, including messages arriving during a stop request                                                         | UI state stays in memory                                               |
| [Desktop adapters](../apps/desktop/src/lib)                                                                                     | Detect the host, invoke specific operations, drain the event channel                                                              | Tauri API and channel management                                       |
| [Native chat commands](../apps/desktop/src-tauri/src/chat.rs)                                                                   | Canonicalize native picker results, create scratch space, connect window lifetime and event delivery                              | Full filesystem paths                                                  |
| [Chat session](../apps/desktop/src-tauri/src/chat/session.rs)                                                                   | Serialize turn admission, reset and cancellation. Hold the last successful provider handle.                                       | Folder, handle, revision and cancellation signals                      |
| [Agent provider](../crates/agent/src/lib.rs) and [Codex adapter](../crates/agent/src/codex.rs)                                  | Validate input, resolve the executable, launch and terminate the process, parse its output                                        | CLI arguments, raw JSON, diagnostics and provider-specific identifiers |
| [Account controller](../apps/desktop/src/lib/account/session.ts) and [device client](../apps/desktop/src/lib/account/device.ts) | Coordinate sign-in, backoff, refresh, cancellation and revocation                                                                 | Device code, bearer token and active attempt                           |
| [Native site policy](../apps/desktop/src-tauri/src/webview.rs) and [credential store](../apps/desktop/src-tauri/src/account.rs) | Limit the opener and HTTP destinations. Serialize storage operations.                                                             | Trusted origin, application ID and OS credential slot                  |

Account status never gates a local turn. A signed-in user has no additional workspace permissions. A provider receives a directory, a borrowed resume handle and a prompt. It receives cancellation and a public event sink separately. It has no access to Tauri state or the Kipivo account through that interface.

## IPC and lifetime

Rust registers four chat commands and four credential commands. The page cannot supply a path, executable, command line, provider handle, keyring service or account name. The Tauri opener has a separate scoped permission for the main window.

The production host, mock host and TypeScript generator share the [same command list](../apps/desktop/src-tauri/src/main.rs). Tauri Specta exports a separate typed module for each command group, including the `Channel<Event>` payload for chat. The import checks restrict each adapter to its own module. Both adapters run in the same WebView. Failed calls reject with public error codes. The [client event declaration](../packages/client/src/agent-event.gen.ts) comes from the same [Rust protocol](../crates/agent/src/protocol.rs) so the transcript and browser simulation can use it without loading Tauri.

| Command              | Input from the page                     | Result                                                                                            |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `new_chat`           | `clearFolder`                           | Clear the handle and optionally the selected directory. Return a display label or null.           |
| `choose_folder`      | None                                    | Open the native picker. Return a display label or null on cancellation.                           |
| `send_message`       | `prompt`, event channel                 | Stream `working` and `message` events. Return the delivered event count as a `u32`.               |
| `stop_reply`         | `channelId` or null for reload recovery | Wait for the targeted turn to finish. Return whether it actually stopped.                         |
| `load_token`         | None                                    | Roll back any unconfirmed save before returning a credential or null. Fail if cleanup is blocked. |
| `save_token`         | `token`                                 | Write to an empty slot and return a provisional write ID.                                         |
| `confirm_token_save` | `writeId`                               | Accept only the outstanding write ID for this native host. Return null.                           |
| `delete_token`       | `token`                                 | Return true after deleting a matching value. Return false for a missing or replaced credential.   |

The [account adapter](../apps/desktop/src/lib/account.ts) returns `signedOut`, `offline`, `pending` or `signedIn`. It calls Better Auth's `device.code`, `device.token`, `getSession` and `signOut` through the configured web origin. Requests omit cookies, reject redirects and bypass the HTTP cache. The two session operations supply a bearer credential. The client builds the browser URL from the configured origin and the validated user code. Browser approval needs no IPC callback.

The native host injects the public web origin before page initialization. It permits the four HTTP paths under `/api/auth` and one verification URL pattern. The session token crosses IPC for storage and remains readable by the local WebView. Keep it out of React state, browser storage, analytics and logs. An unavailable credential store lets the user continue with a temporary session in WebView memory. A 200 JSON null session response clears the displayed account even if local cleanup fails. A timeout or malformed response leaves the credential available for retry. Sign-out compares the credential associated with the displayed session under the native lock. A mismatch triggers a refresh without revocation. A successful deletion precedes server revocation.

For local development and automation, the host supports an [explicit temporary file](./desktop.md#test-without-the-system-credential-store) scoped to one native process. It uses the same four credential commands. The frontend has no permission to select a backend or a filename. The release build excludes this option.

### Chat lifetime

1. The native callback owns the single folder picker permit, even if the WebView drops the request. A second picker returns `CHAT_BUSY`. Resetting the chat or starting a turn invalidates an older selection. Path validation and scratch directory creation run on blocking workers.
2. The session reserves a turn and captures the folder and handle. It releases its lock before creating a scratch directory or running the provider. Stop and close interrupt the wait for scratch creation and command preparation. A blocking filesystem operation may still finish on its worker, but it cannot launch a process or keep the turn reserved.
3. A successful provider result replaces the handle. If the turn fails, its task is dropped, or the provider panics, a guard releases the turn, preserves the previous handle and wakes waiters. A late stop request for an old channel cannot affect a newer turn.
4. The command can finish before the last event reaches the WebView. The adapter waits for the reported count. The reducer retains messages received during a stop request until the actual outcome is known.
5. New chat keeps the folder and any draft edits made while the reset is pending. Reload discards the transcript and asks the host to clear both the handle and folder.
6. Closing a window during a turn requests cancellation. The window waits independently for the turn to exit and ignores duplicate close requests. The session refuses new turns until the window closes or the host reports that closing failed.

The Codex adapter watches the launcher and reads its output concurrently. The adapter owns a Unix process group or Windows job object from launch. Failed exits, broken event delivery, cancellation, timeout and dropped tasks stop the tree even when a worker inherited the output pipe or the launcher has already exited.

### Account cancellation

The account controller serializes restoration, code issuance and credential changes. Each pending attempt owns one in-flight exchange and a retry deadline. The client increases the poll interval on `slow_down`, backs off after transient errors, honors server retry headers and stops at expiry.

Cancellation invalidates the attempt, interrupts code issuance and session checks, closes the dialog and preserves any established session. Each HTTP request has a ten-second deadline. An in-flight exchange can finish so the controller can revoke a late grant. Revocation requires a running WebView and a reachable server.

An OS credential prompt can outlive the page. The worker holds a process mutex and an exclusive lock on an empty file in the application data directory. Other instances retry brief contention for up to 75 ms of backoff before reporting unavailable storage. Between calls the host holds the lock only while a valid confirmation receipt exists.

The native host marks a provisional token with a reserved prefix inside the OS credential store. The prefix contains a character that bearer tokens cannot contain. After checking cancellation and code expiry, the controller disables cancellation before dispatching confirmation. Late cancellation observes that operation's result. Explicit sign-out waits for it to finish. The host consumes a matching receipt before accessing storage, checks the exact stored value and replaces only the matching provisional entry. Confirmation and rollback release the lock even if storage fails.

On cancellation the controller queues a conditional delete immediately. Starting a rollback invalidates the receipt even when the store cannot be opened. After a WebView reload or a native restart, the next load removes any provisional entry before returning a session. If removal fails, the host reports a storage error and retries cleanup on the next load. No credential or receipt is written to the lock file.

Kipivo currently keeps no local transcript database. The CLI can retain its own session files. A read-only sandbox restricts writes and does not confine reads to the selected folder. See [desktop behavior and privacy](./desktop.md#understand-the-trust-boundary).

## Evolution decisions

The following changes require separate product decisions. None of the proposed services or storage layers starts with the current app.

| Trigger                                         | Smallest next change                                                                                                                                                                                                                     | Invariant to verify before shipping                                                                                                                                                                        |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A second local provider                         | Implement the existing Rust `Provider` with its own handle, process policy and event translator. Select it at the host entry.                                                                                                            | A handle belongs to one provider. Switching providers starts cleanly. Test cancellation, incomplete output and event filtering per provider.                                                               |
| Durable projects or history                     | Decide what may be saved and how users clear it. Give projects, conversations, turns and visible messages local IDs. Introduce a storage port and a single writer.                                                                       | Recovery distinguishes completed and interrupted turns. An interrupted turn is never silently replayed. Keep provider handles private and exclude account credentials and raw process output from history. |
| A second client needs the same workspace        | Introduce a runtime-independent protocol and Core. Move state transitions to one owner. Wire storage and execution ports in the host. If execution crosses a process boundary, specify runner messages and test both languages together. | Clients consume the same state and ordered public events. The runner cannot write business tables. Remove the superseded state owner when switching over.                                                  |
| Work must continue after the last window closes | Introduce a local daemon with explicit startup, shutdown and recovery rules. Let clients reconnect using a snapshot and an event cursor.                                                                                                 | Reconnection cannot duplicate a turn. Opening a second window or CLI must not start a competing writer.                                                                                                    |
| A remote client needs workspace access          | Add Link as a transport to the local owner. Define pairing, per-device grants, expiry and revocation before exposing operations.                                                                                                         | Account sign-in alone grants no workspace access. Authorization is checked on the machine that owns the workspace. Keep private keys local.                                                                |
| A task needs write access or isolated worktrees | Specify the permitted operation, project, worktree, approval and cleanup policy in the native execution layer.                                                                                                                           | A stale approval cannot authorize a different turn or target. Preserve user changes on interruption. Read-only execution stays the default.                                                                |

These are independent triggers. Adding a provider does not require a daemon. Keep the [workspace dependency rules](../ARCHITECTURE.md#boundaries-for-future-components) in effect as each need arises. Extract packages only for a real consumer or to isolate a dependency.

## How to change a boundary

- After changing a Rust command, public error or channel payload, run `pnpm --filter desktop generate` and commit [the two command groups and shared event type](./desktop.md#generate-ipc-bindings). The native checks compare all three outputs without updating them.
- Run `pnpm check:arch` for the TypeScript import graph. Features compose in the React entry. A feature uses its own adapter and shared utilities. The [desktop checks](../scripts/architecture-checks/desktop.mjs) resolve directory entries and follow local aliases in exports. Only adapters import Tauri. They expose operations and keep native bindings private.
- Run `pnpm check:desktop` for the [Cargo dependency policy](../scripts/architecture-checks/native.mjs), formatting, Clippy and native tests. Cargo metadata includes renamed, platform-specific, build and development dependencies. Register new local crates explicitly. The [host module tests](../apps/desktop/src-tauri/src/architecture.rs) parse Rust source to keep chat and account independent and Tauri and Codex outside the session.
- Update the [shared IPC examples](../apps/desktop/contracts/ipc.json), Rust serialization tests and [TypeScript contract test](../apps/desktop/src/lib/ipc.test.ts) together. Both the actual adapters and the Tauri mock host exercise the same wire arguments and outcomes. Use synthetic public values. The [Rust test helper](../apps/desktop/src-tauri/src/ipc.rs) compares command registration with the fixture and requires exhaustive examples for events and all three public IPC error enums. Run `pnpm --filter desktop typecheck` and `pnpm --filter desktop test` to verify adapter signatures and translated error codes.
- Run `pnpm check:all` and `pnpm test:e2e` before handoff. The session tests use a deterministic provider. The [native IPC test](../apps/desktop/src-tauri/src/chat/tests.rs) exercises the registered commands in Tauri’s mock runtime. The browser tests simulate the native bridge, verify that account delays leave chat available and exercise a complete cross-origin sign-in through the web proxy. Exercise the actual native bridge separately with a disposable workspace.
