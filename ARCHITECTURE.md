# Kipivo architecture

Kipivo keeps conversation history and execution on the desktop. A configured model endpoint receives selected context. A separate account service handles identity and optional theme preferences.

## What runs today

```mermaid
flowchart LR
  subgraph Desktop["Next desktop"]
    View["React · home and login"] <-->|"MyGo"| Bridge["Go bindings"]
    Bridge --> Gate["Verified workspace calls"]
    Gate --> Owner["Profile runtime · embedded or daemon"]
    Owner --> Chat["Chat, Bots and files"]
    Owner --> Runs["Run manager"]
    Owner --> Timer["Scheduler"]
    Timer --> Runs
    Chat --> DB[("SQLite")]
    Timer --> DB
    Runs --> DB
    Runs --> Context["Authorized sources and local token counts"]
    Context <-->|"projections and counts"| Pi["Bun · Agent policy and Pi loop"]
    Pi <-->|"private pipes"| Runs
    Runs --> Model["Provider adapter"]
    Policy --> Plugin["Approved Pi tool · isolated QuickJS"]
    Policy --> MCP["Approved local MCP tools"]
    Runs --> Policy["Tool policy"]
    Policy --> DB
    Policy --> Fixture["Fixture provider only"]
    Policy --> Web["Public web executor"]
    Web -.-> Internet["Search and approved pages"]
    Bridge --> Account["Account client"]
    Account --> Queue["Per-account theme queue"]
    Account --> Keys["macOS Keychain · Linux Secret Service"]
    Model --> Keys
  end
  Model -.-> Endpoint["Configured model endpoint"]
  Account -.-> HTTP["Nitro + Hono"]
  HTTP --> Auth["Better Auth and oRPC"]
  HTTP --> Pref["Theme preferences"]
  Auth --> PG[("PostgreSQL")]
  Auth -.-> Mail["Optional account email"]
  Mail -.-> Delivery["Resend or SMTP"]
  Pref --> PG
```

The diagram shows the packaged app. [Native development](docs/storage.md#development-storage) uses a separate workspace and defaults to a dedicated SQLite database for session cookies and model keys. The launcher reads [`kipivo.dev.yaml`](kipivo.dev.yaml) before starting MyGo.

The [session gate](apps/desktop/src/features/auth/session-gate.tsx) mounts the [home view](apps/desktop/src/features/home/home-view.tsx) only after verifying a session. MyGo also [checks workspace calls](apps/desktop/session_gate.go) in Go. The [workspace host](apps/desktop/workspace.go) opens a chat profile only after the server resolves the account. The [profile runtime](internal/workspace/runtime.go) recovers local state and owns one SQLite writer. See [access control](docs/adr/0006-workspace-access.md), [workspace ownership](docs/adr/0007-account-workspaces.md) and [mount and dispatch rules](docs/adr/0026-profile-runtime.md). [Vite](apps/desktop/vite.config.ts) prerenders `/` and `/login`. The [account view](apps/desktop/src/features/auth/auth-view.tsx) uses the Go client for native requests and same-origin HTTP in the browser.

The [tray](apps/desktop/tray.go) and scheduler share the desktop process by default. Closing the window locks page access. In [daemon mode](docs/adr/0008-pi-and-daemon.md), the separate daemon owns the profile and continues work after GUI exit. A [silent login launch](apps/desktop/window_session.go) verifies the saved session before opening a profile and retries service outages after 1, 2, 4 and then 8 minutes. This includes waiting for the Linux session bus or Secret Service to start. Sign-out, a missing session, a locked keyring or an access refusal cancels retries. The [headless CLI](apps/cli/main.go) can inspect committed conversation counts without opening a writer.

| Entry point                                                                                      | Responsibility                                                            |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| [Desktop entry](apps/desktop/main.go) and [MyGo config](apps/desktop/mygo.json)                  | Window lifecycle, service wiring, application identity and shutdown       |
| [Workspace host](apps/desktop/workspace.go) and [routes](apps/desktop/workspace_rpc.go)          | Account transitions, page access, GUI subscriptions and daemon forwarding |
| [Profile runtime](internal/workspace/runtime.go) and [search](internal/workspace/search.go)      | Profile recovery, services, scoped credentials and shutdown               |
| [Chat bridge](apps/desktop/chat_bridge.go) and [SQLite](internal/storage/sqlite/store.go)        | Conversations, managed text copies, local queries and transactions        |
| [Run manager](internal/agent/runner.go) and [scheduler](internal/scheduler/scheduler.go)         | Interactive and scheduled runs, events, tool decisions and cancellation   |
| [Provider settings](apps/desktop/provider_bridge.go) and [adapter](internal/provider/openai.go)  | Credential references, model capabilities and streaming requests          |
| [Shared UI](packages/ui/src/index.tsx) and [theme](packages/ui/src/theme.css)                    | Reusable controls, brand and theme tokens                                 |
| [Hono](apps/api/src/app.ts), [oRPC](apps/api/src/rpc.ts) and [auth](packages/auth/src/server.ts) | Authentication, account lookup and preference endpoints                   |
| [Email settings](packages/email/src/env.ts) and [delivery](packages/email/src/index.ts)          | Server-only provider validation and account code delivery                 |
| [Schema](packages/db/src/schema.ts) and [preferences](packages/db/src/preferences.ts)            | Server-owned identities and a revisioned theme record per user            |

## Target topology

The [acceptance record](docs/verification/0.1.x.md) tracks the tested paths. [Research](ROADMAP.md#research) requires both a model with tools enabled and a policy decision. [Web search and public reads](docs/pi-resources.md#web-access) have independent default interactive grants. The workspace owner resolves the account’s search plan and credentials. Scheduled tasks require separate grants. The [preference queue](internal/account/sync_queue.go) keeps pending choices separate from chat history. A server deletion preserves its revision so stale retries cannot recreate the deleted theme.

### Ownership

| State                                                   | Authority                                           | What other components see                      |
| ------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------- |
| Draft text, focused view, scroll position               | React                                               | Ephemeral UI state                             |
| Conversations, messages, attachments, Bot configuration | Desktop Go services                                 | Local snapshots and typed commands             |
| Context selection, compaction, advice and tool order    | Bun worker and Pi agent core                        | Decisions scoped to one run or preview         |
| Model transport, grants, cancellation and persistence   | Go run manager and permission evaluator             | Ordered events and final outcomes              |
| Provider credentials                                    | OS credential store through Go                      | Opaque reference and availability              |
| Accounts and revoked login sessions                     | Better Auth and PostgreSQL                          | A server-verified identity                     |
| Future synchronized data                                | Local records plus an explicit replication protocol | A versioned, opt-in subset with conflict rules |

Local operations should still work when account services are unavailable. A user can send content to a chosen remote provider without enabling cloud history sync. Explain these two network paths separately in the product.

### From a selected answer to a provider request

1. The [conversation service](docs/conversations.md) exposes the selected path. [Admission](internal/agent/admission.go) checks the request ID, visible conversation, selection and target. It commits the input, queued run and first event together. The [message repository](internal/storage/sqlite/messages.go) looks up the next position through the conversation index.
2. The [run manager](docs/runtime.md) snapshots the Bot revision, model and trigger. Go resolves authorized sources on one branch and reports local token counts. The [Bun policy](packages/pi-worker/src/pi-policy.ts) chooses [context](docs/context.md) for the selected [model capabilities](docs/providers.md). The same policy runs during preview and dispatch.
3. The [Pi worker](packages/pi-worker/src/pi-worker.ts) directs model turns, [bounded tool groups and model tasks](packages/pi-worker/src/pi-parallel.ts). The [Go host](internal/agent/work.go) checks recipients and dependencies before dispatch. [ADR 0009](docs/adr/0009-parallel-runs.md) describes capacity, ordering and recovery. Its [resource policy](packages/pi-worker/src/pi-resources.ts) matches skills, expands templates and chooses conversation excerpts. It also handles [intent, plan and memory suggestions](packages/pi-worker/src/pi-advice.ts). Only explicit user actions can persist a proposal or confirm delivery. The [manager](internal/agent/pi.go) enforces the request budget and retains provider credentials in Go. Every proposed tool passes through the [policy evaluator](docs/permissions.md#grant-identity), including work initiated by a scheduler.
4. The [run writer](internal/agent/run_events.go) commits state, events and the cursor before notifying views. [Settlement](internal/agent/settlement.go) can retry the local transaction without repeating a model or tool call. Stable [errors](docs/errors.md) and [diagnostic fields](docs/observability.md) give the UI recovery choices and timing information without exposing raw provider traffic.

Named Bots and the default Bot share the same policy evaluator. Interactive grants apply only to interactive calls. The [security guide](docs/security.md) describes how ownership and trust change at each boundary.

### Module boundaries

Grow the desktop as one Go module. Add a directory when it contains its first working behavior.

- Keep desktop startup and window lifecycle in `apps/desktop`. The page gate and daemon share an [explicit set of operations](apps/desktop/workspace_rpc.go). The daemon handles process control separately.
- Keep profile initialization in `internal/workspace`. The embedded desktop and daemon both install listeners before starting the scheduler. A remote GUI attaches as a reader and forwards commands to the owner.
- Use `internal/chat` for conversation commands, `internal/storage` for SQLite, `internal/agent` for execution, and `internal/provider` for model traffic. Keep branch traversal in chat and request budgeting in the agent module. Keep MyGo types in the binding layer. Tests can use plain Go contexts and fake providers.
- Keep `internal/permissions` and `internal/tools` separate from the provider adapters. Every engine and scheduler submits proposed actions to the same policy code. There is one model loop per run.
- [Bot collaboration](docs/bot-collaboration.md) exposes one Pi tool per paired Bot. Go handles explicit user addresses outside the model catalog, with a separate one-use review per destination. It rechecks the recipient, selected branch and reference before delivery. Child admission and the link to the originating run commit together. Children share cancellation and a bounded delegation count while using their own Bot context and permissions.
- [Pi skills and prompt templates](docs/pi-resources.md) are profile-scoped snapshots. Discovering a file does not install it. Built-in commands start in manual mode. Only opted-in interactive skills expose a versioned file reader, and only package contents are eligible for an approved read.
- [Pi tool plugins](docs/plugins.md) are per-profile source and catalog snapshots. Go checks Bot activation, arguments and approval before dispatch. Each inspection or approved invocation starts a separate Bun process with a fresh QuickJS VM. The agent loop receives the enabled tool definitions and results. The plugin VM receives its own module, call ID and arguments.
- Place view-specific code under `apps/desktop/src/features`. Routes compose features. The [current conversation](apps/desktop/src/features/chat/conversation-selection.ts), [submission receipts](apps/desktop/src/features/chat/run-submission.ts) and [sidebar](apps/desktop/src/features/conversations/conversation-list.ts) each track their own pending work. Shared UI accepts data and callbacks. Avoid importing the native client or server modules into `packages/ui`.
- Keep web account requests in `apps/api`. Only server code imports `@kipivo/auth/server` or opens the PostgreSQL client. The desktop never gets a database URL or a server signing secret.

Use generated MyGo types for local calls and the typed oRPC client for TypeScript API consumers. Keep the [native account client](internal/account/client.go) compatible with the HTTP handlers through explicit transport tests. A TypeScript type alone cannot define its wire format.

## What would change this design?

- **Schedules need automatic restart.** Evaluate OS supervision and automatic version handoff for the optional daemon.
- **A second production client needs the same behavior.** Extract the smallest shared contract or package backed by both clients.
- **Hosted execution becomes the main product.** Move the authority for hosted runs to the service. Access to a user's machine still requires an explicit device capability. Never let two engines drive the same run.
- **Plugins need network, file access or UI hooks.** Define isolation and consent for each capability before expanding the worker interface.

See [decision records](docs/adr/README.md) for trade-offs and [engineering guides](docs/README.md) for individual contracts.
