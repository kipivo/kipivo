# Kipivo Next architecture

Kipivo is designed for a person working on one computer. The first product milestone is a conversation the user can open again without a network connection or a Kipivo account. A remote model or web tool still needs connectivity. This assumption drives the placement of the database, execution loop, and permissions.

## What runs today

```mermaid
flowchart LR
  subgraph Desktop["Desktop process and WebView"]
    View["React · static home page"] <-->|"MyGo binding"| Go["Go · Desktop.Info"]
  end
  subgraph Server["Separate Bun service"]
    HTTP["Nitro + Hono"] --> Auth["Better Auth"]
    HTTP --> RPC["oRPC · me"]
    RPC --> Auth
    Auth --> PG[("PostgreSQL")]
  end
```

The packaged desktop starts independently. The API has no desktop caller yet. The two applications share the repository and build tooling. They can ship independently.

| Entry point                                                                                       | Ownership today                                                       |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [Go main](apps/desktop/main.go) and [MyGo config](apps/desktop/mygo.json)                         | Window lifecycle, application identity, exported build information    |
| [Desktop route](apps/desktop/src/routes/index.tsx) and [Vite config](apps/desktop/vite.config.ts) | Static home, native feature detection, browser preview                |
| [Shared UI](packages/ui/src/index.tsx) and [theme](packages/ui/src/theme.css)                     | Brand asset, theme picker, design tokens and current theme preference |
| [Nitro entry](apps/api/src/index.ts) and [database plugin](apps/api/src/database.ts)              | Server startup, database health check, shutdown                       |
| [Hono app](apps/api/src/app.ts) and [oRPC router](apps/api/src/rpc.ts)                            | HTTP dispatch, authenticated account lookup                           |
| [Auth server](packages/auth/src/server.ts) and [schema](packages/db/src/schema.ts)                | Account policy, database adapter, PostgreSQL identity tables          |

The [December review](docs/review-2026-12-14.md) records the reproduced failures and follow-up inspection. [Phase 0.1](ROADMAP.md#phase-01--foundation-fixes) assigns the fixes to the existing components. The launcher owns the development listener, the Bun API owns request and response headers, Better Auth owns registration transactions, and the database package owns connection settings and test isolation. These changes leave packaged startup independent of the API.

## Target topology

The following diagram is a design for the [roadmap](ROADMAP.md). The local store, run manager, tools, and cloud connection are future work.

```mermaid
flowchart TB
  subgraph Desktop["Desktop"]
    UI["React views"] <-->|"Commands, snapshots, streams"| Bridge["MyGo bindings"]
    Bridge --> Chat["Conversation service"]
    Chat --> Runs["Go run manager"]
    Timer["Scheduler"] --> Runs
    Runs --> Engine["Agent engine"]
    Engine --> Context["Context builder"]
    Context --> Model["Provider adapter"]
    Context --> Store
    Runs --> Metrics["Local diagnostics"]
    Engine --> Gate["Tool policy"]
    Gate --> Tools["Tool adapters"]
    Chat --> Store["Local repositories"]
    Runs --> Store
    Gate --> Store
    Store --> DB[("SQLite")]
    Model --> Keys["OS credential store"]
    Sync["Opt-in sync adapter"] --> Chat
  end
  Model --> Endpoint["Selected model endpoint"]
  Tools --> Resources["Approved resources"]
  Sync -.-> API["Bun API"]
  API --> PG[("PostgreSQL")]
```

### Ownership

| State                                                   | Authority                                           | What other components see                      |
| ------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------- |
| Draft text, focused view, scroll position               | React                                               | Ephemeral UI state                             |
| Conversations, messages, attachments, Bot configuration | Desktop Go services                                 | Local snapshots and typed commands             |
| Execution, tool decisions, cancellation                 | Go run manager and policy module                    | Ordered events and final outcomes              |
| Provider credentials                                    | OS credential store through Go                      | Opaque reference and availability              |
| Accounts and revoked login sessions                     | Better Auth and PostgreSQL                          | A server-verified identity                     |
| Future synchronized data                                | Local records plus an explicit replication protocol | A versioned, opt-in subset with conflict rules |

Local operations should still work when account services are unavailable. A user can send content to a chosen remote provider without enabling cloud history sync. Explain these two network paths separately in the product.

### From a selected answer to a provider request

1. The [conversation service](docs/conversations.md) resolves the selected path and the default Bot. It commits the accepted input and run under one client request ID.
2. The [run manager](docs/runtime.md) snapshots the Bot revision, model and trigger. Each inference uses a [context builder](docs/context.md) that budgets one branch against the [model capabilities](docs/providers.md).
3. The provider adapter emits typed changes. Only the manager can schedule another request. Every proposed tool passes through the [policy evaluator](docs/permissions.md#grant-identity), including work initiated by a scheduler.
4. Go commits state before notifying views. Stable [errors](docs/errors.md) and [diagnostic fields](docs/observability.md) give the UI recovery choices and timing information without exposing raw provider traffic.

The default Bot belongs to phase 1. Phase 2 adds scoped grants to it. Phase 3 adds named Bots and an editor. The [security guide](docs/security.md) describes how ownership and trust change at each boundary.

### Module boundaries

Grow the desktop as one Go module. Add a directory when it contains its first working behavior.

- Keep `main.go` responsible for wiring, startup, and shutdown. Bridge methods validate input, check access, and delegate to application services.
- Start with `internal/chat` for conversation commands, `internal/storage` for SQLite, `internal/agent` for execution, and `internal/provider` for model traffic. Keep branch traversal in chat and request budgeting in the agent module. Keep MyGo types in the binding layer. Tests can use plain Go contexts and fake providers.
- Add `internal/permissions` and `internal/tools` together. Every engine and scheduler submits proposed actions to the same policy code. There is one model loop per run.
- Place view-specific code under `apps/desktop/src/features`. Routes compose features. Shared UI accepts data and callbacks. Avoid importing the native client or server modules into `packages/ui`.
- Keep web account requests in `apps/api`. Only server code imports `@kipivo/auth/server` or opens the PostgreSQL client. The desktop never gets a database URL or a server signing secret.

Use generated MyGo types for local calls and the typed oRPC client for TypeScript API consumers. A future Go cloud client needs a documented transport and compatibility tests. A TypeScript type alone cannot define its wire format.

## What would change this design?

- **Work must continue after the app quits.** Evaluate a supervised background process. Specify who owns the local writer, shutdown, upgrades, and reconnection before splitting processes.
- **A second production client needs the same behavior.** Extract the smallest shared contract or package backed by both clients.
- **Hosted execution becomes the main product.** Move the authority for hosted runs to the service. Access to a user's machine still requires an explicit device capability. Never let two engines drive the same run.
- **Provider or extension maintenance dominates development.** Compare a Pi worker against the Go engine with the same [acceptance scenarios](docs/verification.md#planned-acceptance-tests).

See [decision records](docs/adr/README.md) for trade-offs and [engineering guides](docs/README.md) for individual contracts.
