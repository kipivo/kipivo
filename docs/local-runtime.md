# Local runtime design

The desktop app remains a single Tauri application. The TypeScript session runs in the WebView and can start without the web app, the account API or a background service. The desktop offers a built-in model connection, Codex CLI, Pi over its RPC protocol and an optional external ACP agent. These agents use their own authentication and may contact their model provider. A browser preview has no local execution capability.

The [standalone CLI](./cli.md) runs Pi Agent Core in its own Node.js process. Its [local entry](../packages/agent/src/local.ts) resolves the selected project and a saved model ID. Tool access is limited to listing and reading. The CLI never reads desktop chat history, account credentials or native grants. A single process owns one conversation. Exiting discards it. Explicit background submissions go to the shared [task service](#background-service-and-recovery) instead.

## Current ownership

```mermaid
flowchart LR
    Root["Desktop React entry"] --> Chat["Chat view and hook"]
    Root --> Panel["Terminal tabs and xterm.js"]
    Panel --> TermIPC["TypeScript terminal adapter"]
    TermIPC -->|Tauri| Tabs["Native terminal registry"]
    Tabs --> PTY["PTY and local shell"]
    Root --> Account["Account view and hook"]
    Chat --> Desk["Workspace reducer and task queue"]
    Desk --> Transcript["Client transcript reducer"]
    Desk --> AgentIPC
    Chat --> Session["TypeScript session"]
    Session --> Builtin["Kipivo adapter"]
    Builtin --> AgentIPC
    Session --> Codex["Codex turn adapter"]
    Session --> Pi["TypeScript Pi RPC client"]
    Session --> ACP["TypeScript ACP client"]
    Codex --> AgentIPC["Chat transport"]
    Pi --> AgentIPC
    ACP --> AgentIPC
    Account --> Login["TypeScript account controller"]
    AgentIPC -->|Tauri| Commands["Chat commands and picker"]
    Commands -->|Workspace and selected project| Bridge["Native task bridge"]
    Chat --> TaskClient["Background task client"]
    TaskClient --> AgentIPC
    Standalone["Kipivo CLI"] --> Link["Local task transport"]
    Bridge -->|Local IPC| Service["TypeScript service"]
    Link --> Service
    Service --> Queue["Core and task feed"]
    Queue --> DB["Profile SQLite store"]
    Queue -->|Read-only| Kernel
    Commands --> Library["Account or guest history file"]
    Commands --> Project["Project inspection and reviewed edits"]
    Commands --> Lease["Native process slot"]
    Lease --> Process["Fixed launch and bounded stdio"]
    Process --> Kernel["Bundled Node.js runtime"]
    Kernel --> Models["Pi Agent Core and model API"]
    Kernel --> Tools["Scoped project tools"]
    Commands --> Settings["Provider settings subprocess"]
    Settings --> Profile["Local provider profile"]
    Process --> CLI["Codex CLI, Pi CLI or configured ACP executable"]
    Login --> Client["Better Auth client"]
    Client -->|HTTP| Web["Web proxy and account API"]
    Login -->|Scoped opener| Browser["System browser"]
    Browser -->|Approve or deny| Web
    Login -->|Token IPC| OS["Native credential store"]
```

Arrows show the path of a request. The [TypeScript session](../apps/desktop/src/lib/agent/session.ts) selects a provider. Only the transport depends on Tauri chat bindings. The agent crate has no dependency on the host.

| Boundary                                                                                                                        | Owns                                                                                                                                        | Keeps private                                         |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| [React entry](../apps/desktop/src/main.tsx) and [features](../apps/desktop/src/features)                                        | Compose account and terminal controls into the chat layout. Views render state. Hooks coordinate user actions, lifecycle and stale replies. | Draft, focus and dialog state                         |
| [Client reducer](../packages/client/src/agent.ts)                                                                               | The visible transcript, including messages arriving during a stop request                                                                   | UI state stays in memory                              |
| [Session](../apps/desktop/src/lib/agent/session.ts) and [providers](../apps/desktop/src/lib/agent)                              | Serialize turns and permission changes, switch agents, handle Pi RPC and ACP, filter records, track thread IDs and cancel requests          | Raw output, protocol state and real provider IDs      |
| [Chat transport](../apps/desktop/src/lib/agent/transport.ts)                                                                    | Request Codex access, start a fixed launch, send bounded lines, stop the matching process and drain the channel                             | Tauri bindings and channel IDs                        |
| [Native chat commands](../apps/desktop/src-tauri/src/chat.rs)                                                                   | Canonicalize picker results, confirm chat permissions, create scratch space, connect window lifetime and event delivery                     | Picker and scratch access                             |
| [Native session](../apps/desktop/src-tauri/src/chat/session.rs)                                                                 | Enforce chat grants and one active chat process, reject stale writes and wait for shutdown                                                  | Folder, grant, revision and cancellation signals      |
| [Agent crate](../crates/agent/src/lib.rs)                                                                                       | Validate launches, resolve executables, own process trees and bound stdio                                                                   | Executable paths, process handles and stderr          |
| [Terminal adapter](../apps/desktop/src/lib/terminal.ts) and [pane](../apps/desktop/src/features/terminal/terminal-pane.tsx)     | Serialize input, pace output and resize the emulator                                                                                        | Terminal bytes and in-memory scrollback               |
| [Terminal commands](../apps/desktop/src-tauri/src/terminal.rs) and [PTY](../crates/agent/src/pty.rs)                            | Bound the number of shells, launch the system shell and own its lifetime                                                                    | Shell selection, native paths and PTY handles         |
| [Account controller](../apps/desktop/src/lib/account/session.ts) and [device client](../apps/desktop/src/lib/account/device.ts) | Coordinate sign-in, backoff, refresh, cancellation and revocation                                                                           | Device code, bearer token and active attempt          |
| [Native site policy](../apps/desktop/src-tauri/src/webview.rs) and [credential store](../apps/desktop/src-tauri/src/account.rs) | Limit the opener and HTTP destinations. Serialize storage operations.                                                                       | Trusted origin, application ID and OS credential slot |

Account status never gates a local turn. A signed-in user has no additional workspace permissions. The provider interface takes a prompt, an event sink and an optional access profile and model selection. It returns a completion promise and a stop action. Providers receive a restricted transport. The account adapter is separate.

## IPC and lifetime

Rust registers fifteen chat commands, five terminal commands and four credential commands. The host chooses the working directory, executable, fixed flags, credential directory and site-specific filename. It accepts a validated Codex resume argument. Codex takes its prompt on stdin and receives EOF. The built-in runtime, Pi and ACP allow bounded writes after launch. The renderer can select these profiles with `{kind: "kipivo", access}`, `{kind: "pi", access}` or `{kind: "external"}` and cannot attach extra fields. The Tauri opener has a separate scoped permission for the main window.

The production host, mock host and TypeScript generator share the [same command list](../apps/desktop/src-tauri/src/main.rs). Tauri Specta exports a separate typed module for each command group, including the `Channel<Frame>` payload for chat. The import checks restrict each adapter to its own module. All three adapters run in the same WebView. Failed calls reject with public error codes. The [client event union](../packages/client/src/agent.ts) describes public tool steps, coarse activity, usage, compaction, complete messages, replacements and streamed fragments. It is independent of the [Rust transport](../crates/agent/src/lib.rs).

| Command               | Input from the page                                                                                                                         | Result                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `new_chat`            | `clearFolder`, optional workspace key (history owner or temporary workspace)                                                                | Reset chat grants. A workspace change requires clearing the folder and retires the previous agent and picker registry. |
| `model_catalog`       | Source (`codex`, `pi` or `piList`)                                                                                                          | Read the local model listing in scratch space, independently of the conversation.                                      |
| `choose_folder`       | None                                                                                                                                        | Open the native picker. Return a display label or null on cancellation.                                                |
| `request_chat_access` | `access`, `locale` (`en` or `zh-CN`)                                                                                                        | Revoke writes immediately or request native confirmation. Return false on cancellation.                                |
| `provider_settings`   | A typed list, save or remove action                                                                                                         | Execute one request in scratch space. Return public provider metadata.                                                 |
| `start_agent`         | Launch profile and channel. The built-in agent, Codex and Pi take access. Codex also takes a prompt, optional thread ID and model settings. | Return the delivered frame count on success. An interactive process stays open until shutdown.                         |
| `write_agent`         | `channelId`, one UTF-8 line                                                                                                                 | Queue a nonempty line of at most 128 KiB on the matching interactive process. Reject CR, LF and NUL.                   |
| `stop_reply`          | `channelId` or null for reload recovery                                                                                                     | Wait for the targeted process to finish. Return whether it actually stopped.                                           |
| `selected_project`    | None                                                                                                                                        | Return the selected folder's digest, or null without a project.                                                        |
| `reopen_project`      | Project key                                                                                                                                 | Reopen a folder previously chosen through the picker on this page.                                                     |
| `inspect_project`     | Selected project key and a typed action                                                                                                     | List relative names, read Git changes, display a diff with available file versions or preview a single-file patch.     |
| `approve_patch`       | Project key, patch, preview revision and dialog locale                                                                                      | Require native confirmation and revalidate the reviewed edit before replacement.                                       |
| `load_library`        | History owner                                                                                                                               | Read the selected owner’s opt-in history and revision.                                                                 |
| `background_tasks`    | Current workspace owner and one typed task action. A submission takes a selected project ID.                                                | Bounded JSON decoded by the shared task client. No endpoint or local connection key.                                   |
| `save_library`        | History owner, expected revision and JSON or null                                                                                           | Conditionally replace or remove only that owner’s local history. Return the new revision.                              |
| `open_terminal`       | `size` with `cols` and `rows`                                                                                                               | Start the system shell in the current native workspace. Return a fresh numeric ID.                                     |
| `read_terminal`       | `id`                                                                                                                                        | Wait for up to 16 KiB of output. An empty byte array marks EOF.                                                        |
| `write_terminal`      | `id`, `data`                                                                                                                                | Write 1 to 16,384 bytes exactly as supplied, including control bytes.                                                  |
| `resize_terminal`     | `id`, `size`                                                                                                                                | Apply the new terminal size. Sizes must be 1–1,000 columns and 1–500 rows.                                             |
| `close_terminal`      | `id`                                                                                                                                        | Release the slot and reap the shell. Return false for a stale ID.                                                      |
| `load_token`          | None                                                                                                                                        | Roll back any unconfirmed save before returning a credential or null. Fail if cleanup is blocked.                      |
| `save_token`          | `token`                                                                                                                                     | Write to an empty slot and return a provisional write ID.                                                              |
| `confirm_token_save`  | `writeId`                                                                                                                                   | Accept only the outstanding write ID for this native host. Return null.                                                |
| `delete_token`        | `token`                                                                                                                                     | Return true after deleting a matching value. Return false for a missing or replaced credential.                        |

The [account adapter](../apps/desktop/src/lib/account.ts) returns `signedOut`, `offline`, `pending` or `signedIn`. It calls Better Auth's `device.code`, `device.token`, `getSession` and `signOut` through the configured web origin. Requests omit cookies, reject redirects and bypass the HTTP cache. The two session operations supply a bearer credential. The client builds the browser URL from the configured origin and the validated user code. Browser approval needs no IPC callback.

The native host injects the public web origin before page initialization. It permits the four HTTP paths under `/api/auth` and one verification URL pattern. The session token crosses IPC for storage and remains readable by the local WebView. Keep it out of React state, browser storage, analytics and logs. An unavailable credential store lets the user continue with a temporary session in WebView memory. A 200 JSON null session response clears the displayed account even if local cleanup fails. A timeout or malformed response leaves the credential available for retry. Sign-out compares the credential associated with the displayed session under the native lock. A mismatch triggers a refresh without revocation. A successful deletion precedes server revocation.

The host stores a [session file](./desktop.md#desktop-session-files) for each web origin under `~/.kipivo-dev/sessions/` for Dev and `~/.kipivo/sessions/` for Prod. The application ID selects the directory independently of build optimization. The [file store](../apps/desktop/src-tauri/src/account/file.rs) derives the filename from the scheme, host and port. It writes a private temporary file and atomically replaces the destination in the same directory. Only local debug runs can opt into the system store or a process-scoped temporary file. All modes use the same four credential commands. The WebView cannot choose a backend or a filename.

### Built-in agent

The [desktop script](../apps/desktop/scripts/desktop.mjs) builds a single Node entry from [the agent package](../packages/agent). Cargo embeds that file for desktop checks, development and packaging. Standalone Cargo checks skip bundling and cannot start the built-in runtime.

Packaging selects a [verified Node.js distribution](../scripts/workspace/node-runtime.mjs) for the target and passes its fixed sidecar name to Cargo. The [native launcher](../crates/agent/src/executable.rs) resolves that executable beside the running application for both settings and chat. A missing or symlinked runtime fails closed. Packaged builds ignore `KIPIVO_NODE_BIN` and PATH for runtime selection. Source development and native checks reuse the workspace Node.js process executable. The native process owner writes the embedded bytes to a temporary module, fixes the access argument and local profile path, and retains the module until the child exits. It never passes prompts or API keys on the command line.

The [settings mode](../packages/agent/src/providers.ts) runs separately from the active chat. A serialized invocation accepts one JSON action on stdin. The host limits the request to 16 KiB and validates a separate response type with no credential field. The profile holds up to 32 connections. Every save rotates the connection ID. A saved key can be reused only for the exact same endpoint. Files are replaced atomically and private to the owner on Unix. Provider credentials and account tokens have separate lifetimes.

The [interactive mode](../packages/agent/src/runner.ts) pins the first connection ID and accepts numbered prompt, compact and abort records. The [kernel](../packages/agent/src/kernel.ts) uses Pi Agent Core directly with sequential tools. The [OpenAI-compatible stream](../packages/agent/src/model.ts) uses the selected endpoint and rejects redirects. The dedicated child discards inherited `OPENAI_*` settings before creating an SDK client, including custom headers and debug logging. A prompt can start up to 32 conversational model requests. Only visible assistant text, numbered tool steps, activity, context counts and stable completion codes reach the client. Aborted or failed turns restore the previous in-memory messages. File operations already completed remain in effect.

Before each model call the [context planner](../packages/agent/src/context.ts) compares usage with the context window minus reserved output. At 85% of that input budget it can replace older exchanges with a summary. The same model summarizes the transcript without tools, splitting oversized input into at most eight sequential requests. Each request carries the preceding notes forward. If any request fails or is cancelled, the previous context remains intact. The current request stays verbatim and tool calls remain paired with their results. Manual compaction uses the same path between turns. Summaries stay private to the child process. Switching sources, changing the grant or reopening the project ends that process. When the chat continues across a source or permission change, it uses the same bounded visible-history handoff as other interactive providers.

### Model selection

The native host admits at most two concurrent metadata reads. Each read runs a fixed command in scratch space with a six-second process timeout and an 8 MiB output limit. The host projects `codex debug models --bundled` onto model metadata, excluding instructions. For `pi`, the host sends one fixed `get_available_models` RPC to a restricted offline Pi process and closes stdin. It exposes provider and model IDs, rank, image and reasoning support, and the availability of each known thinking level. Headers, endpoints and provider-specific mapping values stay out of the catalog response. The `piList` fallback uses `--list-models` with stdin closed when a CLI cannot answer the RPC.

Catalog and chat launches share the executable search path, including the user’s Bun and pnpm directories for GUI launches. Refreshing the picker replaces each catalog independently without sending a prompt or closing an interactive process. The [TypeScript catalog](../apps/desktop/src/lib/agent/models.ts) normalizes model IDs, filters visible entries and exposes supported settings. Only favorite identifiers persist in local storage.

The launcher validates Codex model IDs and accepts a closed reasoning enum and a Fast boolean. It constructs fixed arguments for both fresh and resumed turns. Pi selects an explicit model via `set_model` before the prompt. When the response includes model metadata, both the provider and model ID must match. A rejected selection never falls through to the previous model. ACP uses its configured model.

The [Pi settings adapter](../apps/desktop/src/lib/agent/pi-settings.ts) reads the active level with `get_state` before the first explicit override for a model. It sends `set_thinking_level` for a change and verifies the effective level with another `get_state`, since Pi may clamp unsupported levels. A rejected or mismatched setting blocks the prompt. Selecting **Default** or switching models restores the original level before continuing. The adapter keeps this state in the current process only.

### Chat permissions

The [selector](../apps/desktop/src/features/chat/access-menu.tsx) requests a profile between turns. TypeScript preserves the private thread ID and passes the chosen profile on every launch. The [native session](../apps/desktop/src-tauri/src/chat/session.rs) checks the requested profile before reserving a process. A missing or mismatched write grant returns `ACCESS_REQUIRED`. The WebView cannot supply confirmation text, a path or arbitrary CLI flags.

| Profile          | Codex sandbox        | Lifetime                                                                                 |
| ---------------- | -------------------- | ---------------------------------------------------------------------------------------- |
| `readOnly`       | `read-only`          | Default, including scratch chats. Returning to this profile revokes any write grant.     |
| `workspaceWrite` | `workspace-write`    | After confirmation, for the current project and chat.                                    |
| `fullAccess`     | `danger-full-access` | After separate confirmation, for all remaining messages in this chat, including retries. |

Neither grant expires when a turn completes, fails or stops. The native confirmation uses the picked directory and shares the folder picker permit. A changed session revision invalidates the decision. The launcher checks the canonical directory again before either write profile runs. A new chat, folder change or page reload revokes the grant. Reload also requests cancellation of a running agent process with write access. Permissions are never stored on disk by Kipivo.

Pi launches with read and search tools in all modes. The workspace profile adds only `project_edit` and `project_write` via a [bundled extension](../crates/agent/src/pi-workspace.mjs). The extension supplies file operations to Pi’s tool factories, checks project paths and rejects links. Full access enables the built-in `edit`, `write` and `bash` tools. Pi fixes its tool list at startup, so changing permissions closes the current Pi process before requesting a native decision. The next send uses the approved profile, including the previous profile if the dialog was cancelled. ACP manages its own permissions and leaves the chat grant intact.

### Switching model sources

The [TypeScript session](../apps/desktop/src/lib/agent/session.ts) treats each Pi provider as a separate source under the same Pi picker tab. Changing models within the same source keeps the current process. Switching sources releases the interactive process and retains the transcript, draft, workspace and grant. The target receives nothing until the next explicit send.

The [history adapter](../apps/desktop/src/lib/agent/history.ts) tracks completed user and assistant exchanges in memory. It applies the same presentation events as the visible chat and excludes failed or stopped turns, raw tool events and provider identifiers. It records the original question before adding context, so repeated switches never nest previous handoffs. The next send shares prior exchanges automatically. A new chat, confirmed folder change or reload drops the active binding and grant. Explicitly reopening a conversation restores completed exchanges from the workspace.

Codex can resume its private thread. A cursor advances only after success, so returning to that thread supplies the turns completed elsewhere since its last reply. The built-in agent, Pi and ACP use one interactive slot. Once closed they start fresh with the available exchanges. The adapter quotes past turns separately from the current request, favoring the first missing task and most recent results within the 16,000-character launch limit. It marks omitted text and rejects a request that leaves insufficient room for context. The current request is never truncated.

### Workspace, tasks and local history

The [workspace reducer](../apps/desktop/src/features/chat/workbench.ts) keeps the active conversation, previous threads, project notes and task records outside the model context. A turn links a user message index to its timing, model, public steps and optional task. [Step adapters](../apps/desktop/src/lib/agent/steps.ts) map provider events to turn-local IDs, a category, status and optional relative display name. Only simple recognized commands can provide check evidence. Missing completion data stays unverified.

The [scheduler](../apps/desktop/src/features/chat/task-queue.ts) selects one eligible task from the active chat. Dependencies wait for a completed predecessor. One-shot time and reply triggers run with read-only access. The chat controller requires a live, matching model and permission choice. Only manual resumption can rearm work after leaving the conversation. Roles use separate provider instances and pass bounded visible exchanges through the session. Private thread IDs and past attachment bodies stay out of the handoff.

The [history codec](../apps/desktop/src/features/chat/library-codec.ts) allowlists visible state. It marks unfinished turns interrupted and holds queued or running tasks on restore. The [writer](../apps/desktop/src/features/chat/library.ts) coalesces updates behind a conditional save. Rust locks the [history file](../apps/desktop/src-tauri/src/chat/library.rs) for revision checks and replacement per owner. The owner is `guest` or the lowercase SHA-256 digest of a JSON array containing the configured web origin and verified user ID. Access to this file is a logical partition in the trusted client. A pending or offline restoration never falls back to another user’s saved data. Each writer captures the owner before starting. Returning to that owner waits for outstanding writes in this window. Legacy unscoped history stays unassigned. History is unencrypted and limited to 8 MiB under the application's local data directory. A stale writer cannot replace or delete a newer snapshot. A project key groups chats across restarts but only the native picker can repopulate the in-memory folder registry.

The [inspector](../apps/desktop/src-tauri/src/chat/project.rs) lists up to 4,000 relative file names, checks up to 16,000 directory entries, and returns up to 128 Git changes against HEAD. Diff and version views are bounded. An [edit proposal](../apps/desktop/src-tauri/src/chat/project/review.rs) binds the session revision, canonical project, relative path, file identity, input patch and both text versions. The host computes the actual diff, checks the revision before prompting and rechecks the file on approval. A confirmed replacement consumes the review and preserves the current chat grant. On Unix, directory handles anchor staging and replacement without following symlinks.

### Background service and recovery

[Background submissions](./desktop.md#run-a-background-task) have a separate lifetime from the conversation. Only an explicit submission or service start creates a new worker in an unused profile. A native CLI can also host the worker in the foreground with `kipivo serve`. The desktop starts the embedded service with its packaged Node.js runtime in a separate process group. Foreground shutdown does not own that process. A service manager can supervise the CLI on Linux.

The [shared task client](../packages/client/src/tasks.ts) validates [protocol messages](../packages/protocol/src/tasks.ts). The desktop passes a typed action through [the host](../apps/desktop/src-tauri/src/chat/service.rs). The host verifies the current account or guest slot, resolves a selected project key and checks the selection again after waiting for startup. A temporary workspace cannot access saved tasks. The CLI deliberately selects the guest slot. This isolates application workspaces within a trusted OS login. Anyone with full access to that OS user can read the local files.

The [transport](../packages/link/src/index.ts) sends one bounded JSON line each way over a Unix socket or Windows named pipe. No network listener is required. Concurrent CLI clients reserve one launch with an exclusive `starting` file. The launcher removes it after connecting or failing. A later client can reclaim an abandoned reservation after 30 seconds. A private endpoint file advertises a fresh key for each service instance. The endpoint file, socket and [SQLite queue](../packages/daemon/src/store.ts) live in `tasks-v1` under the current profile. Unix permissions are `0700` for the directory and `0600` for its private files. The queue contains plaintext instructions, project identities and paths, model connection IDs, status and final answers. Credentials remain in the existing provider store. Deleting a task removes its contents and retains an owner and ID tombstone to reject redelivery. Each owner can retain up to 100 tasks.

The [daemon](../packages/daemon/src/index.ts) acquires the exclusive SQLite lock before replacing stale IPC state or recovering tasks. It serializes commands and runs one job at a time. The [queue](../packages/core/src/index.ts) persists each transition before publishing it. It schedules eligible jobs by due time or creation time. It durably marks a job running before invoking the model. The [execution adapter](../packages/daemon/src/execution.ts) checks the project directory identity and original model connection again, then creates a fresh read-only agent. A run has a ten-minute deadline and a final answer limit of 131072 UTF-16 code units. Results contain public answers or bounded error codes. Tool bodies and incomplete responses are excluded from the queue.

The [feed](../packages/core/src/feed.ts) serves a metadata snapshot, followed by changes since the last cursor. Each workspace has its own sequence. The instance ID changes at every restart. A missing, expired or previous-instance cursor receives a fresh snapshot. Removing a task clears earlier replay data. Only a detail request can return the saved instruction and answer. Attempt numbers protect a retried task from stale cancellation and removal.

| Event                               | Recovery                                                                                                                                                                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A window closes or changes accounts | The independent service continues. The next client synchronizes the matching owner's list.                                                                                                                                                                                                                     |
| A client loses a submission reply   | The client can look up the ID or resubmit the same request with that ID. Different content or a retired ID is rejected.                                                                                                                                                                                        |
| The service crashes                 | A stale marker permits restart on sync. Either client can stop recovery under the queue lock. Late recovery processes recheck the marker before launching jobs. Queued work is restored and overdue jobs become eligible. Running jobs become interrupted because the provider may already have received them. |
| A user stops the service            | An active job is interrupted, queued work remains saved and the marker is removed. A fresh start or submission is required. Another workspace's pending work blocks this action.                                                                                                                               |
| A user cancels or retries           | Cancellation is durable before abort. Late results cannot replace it. Retry creates a new attempt only for a failed or interrupted job.                                                                                                                                                                        |

### Chat lifetime

1. The TypeScript session admits one turn, permission change or reset at a time. The host reserves one process slot before scratch setup and releases the lock during filesystem work. Stop and window close interrupt setup. A cancelled lookup cannot launch a process later.
2. A native picker permit survives the calling page. A second picker returns `CHAT_BUSY`. A reset, new launch or process write invalidates an older selection. Cancelling the picker preserves the conversation. Confirming it stops an idle interactive process before applying the new folder.
3. The [Codex provider](../apps/desktop/src/lib/agent/codex.ts) parses JSON lines and waits for successful process exit and the reported frame count. It commits the thread ID only after a single valid `thread.started`, visible assistant text and a final `turn.completed`. The previous ID survives an interrupted or incomplete turn. A channel ID only addresses a running process.
4. The [ACP client](../apps/desktop/src/lib/agent/acp.ts) opens one duplex stream on the first prompt. The `ready` frame supplies the actual working directory. The SDK initializes with empty capabilities, creates a session with no MCP servers and reuses its ID for follow-ups. Text chunks retain their whitespace. The client asks for cancellation with `session/cancel`. A two-second grace period permits an acknowledged cancellation to preserve the session. A stuck connection is terminated. Starting a new chat or switching providers closes the old connection.
5. The [Pi client](../apps/desktop/src/lib/agent/pi.ts) reuses one `pi --mode rpc --no-session` process while its source and permissions remain unchanged. The [shared lifecycle](../apps/desktop/src/lib/agent/interactive.ts) owns admission, exit and termination for all interactive providers. Pi commands use unique string IDs. A successful `prompt` response acknowledges acceptance. The client waits for `agent_settled` because `agent_end` can precede another run. A stop sends `abort` and waits up to two seconds for both the response and settlement before forcing a disconnect. Startup has a 30-second deadline and each accepted prompt has ten minutes.
6. If Pi is missing or rejects the first prompt, the next explicit send may retry setup once cleanup succeeds. The app never replays a prompt. A rejected follow-up leaves the established session intact. After a disconnect the user can switch sources to continue from the transcript or start a new chat.
7. A stop action is bound to its turn, even when two prompts share one process. The reducer holds messages arriving during a stop until the outcome is known. Reload discards the transcript and provider IDs and requests a clean native workspace. The page can stop a leftover process explicitly before retrying.
8. A native guard releases the process slot and wakes waiters on completion, panic or task cancellation. Closing the window independently requests cancellation and waits for the active process. Duplicate close requests cannot start a second shutdown.

The [native runner](../crates/agent/src/process.rs) watches the launcher while writing stdin and reading UTF-8 stdout lines of less than 8 MiB. It discards stderr. A Unix process group or Windows job object covers descendants on failure, timeout, broken delivery, cancellation and dropped tasks.

Raw stdout, the interactive working directory and real session IDs cross IPC into the trusted WebView. The [Pi decoder](../apps/desktop/src/lib/agent/pi-messages.ts) streams assistant text and sanitized tool activity. Image-capable Pi models can receive one size-limited JPEG with a prompt. It reconciles the last streamed message with the final assistant text using the reducer's `replace` event. Internal reasoning, tool arguments, tool results and diagnostics stay out of the transcript. The Pi adapter sends only `set_model`, `prompt` and `abort`. Unexpected extension UI requests close the connection.

The [ACP decoder](../apps/desktop/src/lib/agent/acp-messages.ts) accepts only text deltas and tool activity for the current session. The client sends one text block per prompt, declines permissions and rejects client filesystem, terminal and extension requests. Only the public events and known error codes reach the chat view. Never log or persist wire records.

These restrictions on protocol messages run in TypeScript. A script with access to the native bridge can write arbitrary bounded lines to an active interactive process. Keep the WebView free of untrusted scripts. Pi and external executables run with the user’s OS permissions. Pi’s [fixed tool list](./desktop.md#use-pi-in-chat) limits the model and provides no OS isolation.

### Terminal lifetime

Only the local main WebView can use the terminal commands. The UI opens a shell on explicit user action. The host reserves one of four slots, snapshots the native project or scratch directory and uses the system shell selected by the host environment. It accepts no executable, arguments, environment overrides or path from the renderer. A tab remains independent of later folder changes and chat resets.

The adapter serializes input in byte chunks. It waits for xterm.js to consume each output chunk before requesting more. Reads and writes run off the UI thread and never hold the registry lock. Hiding a tab leaves the shell running. EOF, an I/O error or unmount closes the session. Reload and window destruction clear active and pending slots. IDs remain unique across reloads, so stale operations cannot reach a newer shell.

Terminal access grants the trusted WebView the ability to run arbitrary commands with the user's OS permissions. The TypeScript module checks keep the terminal separate from chat and account code. They do not sandbox a compromised WebView. The ACP client still rejects terminal requests. Keep PTY input, output and scrollback out of logs, storage and model context. The shell and its child programs control their own history.

### Account cancellation

The account controller serializes restoration, code issuance and credential changes. Each pending attempt owns one in-flight exchange and a retry deadline. The client increases the poll interval on `slow_down`, backs off after transient errors, honors server retry headers and stops at expiry.

Cancellation invalidates the attempt, interrupts code issuance and session checks, closes the dialog and preserves any established session. Each HTTP request has a ten-second deadline. An in-flight exchange can finish so the controller can revoke a late grant. Revocation requires a running WebView and a reachable server.

An OS credential prompt can outlive the page. The worker holds a process mutex. Both persistent stores also take an exclusive lock on the empty `.lock` file in the profile’s sessions directory. Other instances retry brief contention for up to 75 ms of backoff before reporting unavailable storage. Between calls the host holds the lock only while a valid confirmation receipt exists.

The native host marks a provisional token with a reserved prefix in the selected store. The prefix contains a character that bearer tokens cannot contain. After checking cancellation and code expiry, the controller disables cancellation before dispatching confirmation. Late cancellation observes that operation's result. Explicit sign-out waits for it to finish. The host consumes a matching receipt before accessing storage, checks the exact stored value and replaces only the matching provisional entry. Confirmation and rollback release the lock even if storage fails.

On cancellation the controller queues a conditional delete immediately. Starting a rollback invalidates the receipt even when the store cannot be opened. After a WebView reload or a native restart, the next load removes any provisional entry before returning a session. If removal fails, the host reports a storage error and retries cleanup on the next load. No credential or receipt is written to the lock file.

Kipivo keeps no local transcript database. Pi sessions stay in memory. Codex and ACP agents may retain session files. The default Codex sandbox restricts writes and allows reads outside the selected folder. Full access also permits changes outside that folder. See [desktop behavior and privacy](./desktop.md#understand-the-trust-boundary).

## Evolution decisions

The following changes would extend the existing local service and require separate product decisions.

| Trigger                                         | Smallest next change                                                                                                                                                                                | Invariant to verify before shipping                                                                                                         |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Another local provider                          | Point `KIPIVO_ACP_BIN` at a compatible agent. For a different protocol, implement a TypeScript provider and change the native launch policy only if it needs a new executable profile or transport. | Each session ID belongs to one provider. Test switching, cancellation, incomplete output and private field filtering.                       |
| A remote client needs workspace access          | Design an authenticated remote transport separate from the local socket. Define pairing, per-device grants, expiry and revocation before exposing operations.                                       | Account sign-in alone grants no workspace access. Authorization is checked on the machine that owns the workspace. Keep private keys local. |
| A task needs isolated worktrees or finer grants | Specify the permitted operation, project, worktree, approval and cleanup policy in the native execution layer.                                                                                      | A stale approval cannot authorize a different turn or target. Preserve user changes on interruption. Read-only execution stays the default. |

These are independent triggers. Adding a provider does not require a daemon. Keep the [workspace dependency rules](../ARCHITECTURE.md#boundaries-for-future-components) in effect as each need arises. Extract packages only for a real consumer or to isolate a dependency.

## How to change a boundary

- After changing a Rust command, public error or channel payload, run `pnpm --filter desktop generate` and commit [the three command groups](./desktop.md#generate-ipc-bindings). The native checks compare the generated outputs without updating them.
- Run `pnpm check:arch` for the TypeScript import graph. Features compose in the React entry. A feature uses its own adapter and shared utilities. The [desktop checks](../scripts/architecture-checks/desktop.mjs) resolve directory entries and follow local aliases in exports. Only adapters import Tauri. They expose operations and keep native bindings private.
- Run `pnpm check:desktop` for the [Cargo dependency policy](../scripts/architecture-checks/native.mjs), formatting, Clippy and native tests. Cargo metadata includes renamed, platform-specific, build and development dependencies. Register new local crates explicitly. The [host module tests](../apps/desktop/src-tauri/src/architecture.rs) parse Rust source to isolate terminal access and keep chat and account independent and keep provider selection outside the native session.
- Update the [shared IPC examples](../apps/desktop/contracts/ipc.json), Rust serialization tests and [TypeScript contract test](../apps/desktop/src/lib/ipc.test.ts) together. Both the actual adapters and the Tauri mock host exercise the same wire arguments and outcomes. Use synthetic public values. The [Rust test helper](../apps/desktop/src-tauri/src/ipc.rs) compares command registration with the fixture and requires exhaustive examples for launches, frames and all public IPC error enums. Run `pnpm --filter desktop typecheck` and `pnpm --filter desktop test` to verify adapter signatures and translated error codes.
- Run `pnpm check:all` and `pnpm test:e2e` before handoff. The TypeScript tests exercise Pi RPC and the ACP SDK over a synthetic transport. The native tests exercise all three agent launch paths and a real PTY with local test programs on Unix. The [native IPC test](../apps/desktop/src-tauri/src/chat/tests.rs) exercises the registered commands in Tauri’s mock runtime. The browser tests simulate the native bridge, verify that account delays leave chat available and exercise a complete cross-origin sign-in through the web proxy. Exercise the actual native bridge separately with a disposable workspace.
