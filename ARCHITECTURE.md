# Kipivo architecture

Kipivo has four entry points. The CLI executes TypeScript with Node.js. The Tauri desktop app runs a local coding agent. The web app and API provide account access. Account requests and local workspace operations follow separate paths.

## Desktop and CLI

The [local runtime design](./docs/local-runtime.md) describes the command surface, state ownership, cancellation and the conditions for introducing storage, another provider, a daemon or Link.

- The [React entry](./apps/desktop/src/main.tsx) composes chat and account controls. Each feature keeps its interaction logic in a hook. Only [desktop adapters](./apps/desktop/src/lib) import Tauri APIs. They expose operations and public data to the features. The runtime-independent [transcript reducer](./packages/client/src/agent.ts) owns visible messages.
- The [native entry](./apps/desktop/src-tauri/src/main.rs) wires the two independent command groups. [Chat commands](./apps/desktop/src-tauri/src/chat.rs) own the native picker, scratch folder and event channel. The [session](./apps/desktop/src-tauri/src/chat/session.rs) manages the selected folder, one active turn, cancellation and an opaque provider handle. The page cannot choose an executable or supply arbitrary command arguments.
- Tauri Specta generates separate command groups from the Rust registration list. Only the [chat adapter](./apps/desktop/src/lib/agent.ts) may import [chat commands](./apps/desktop/src/lib/chat.bindings.gen.ts). Only the [credential adapter](./apps/desktop/src/lib/account/storage.ts) may import [account commands](./apps/desktop/src/lib/account.bindings.gen.ts). The agent crate's optional `specta` feature describes the public channel payload. The [shared event type](./packages/client/src/agent-event.gen.ts) comes from that same Rust enum and has no Tauri dependency.
- The [agent crate](./crates/agent/src/lib.rs) defines a provider interface. Its [Codex adapter](./crates/agent/src/codex.rs) launches the installed CLI with a read-only sandbox and sends the prompt over standard input. The [event parser](./crates/agent/src/codex/turn.rs) translates CLI output into public events. Keep raw process output, private reasoning, thread identifiers and credentials out of the UI and logs.
- The desktop shell loads bundled assets without a development server. A real conversation requires the native host and a configured Codex installation. A local CLI may still contact its model provider. Workspace data does not travel through Kipivo's account API.
- The ordinary browser preview only edits drafts. The [desktop web command](./apps/desktop/scripts/web.mjs) starts a development-only page on port 1420, the website and the API with disposable PGlite. The [runtime adapter](./apps/desktop/src/lib/runtime.ts) selects this mode only on the loopback Vite server outside Tauri. The [simulated agent](./apps/desktop/src/lib/agent/demo.ts) supplies sample folder labels and events without exposing IPC. The same account controller uses the local web origin, a new tab and no credential store. See [browser development](./docs/desktop.md#develop-in-a-browser).
- The CLI parses arguments, calls the runtime-independent client package, and prints the result. Run `pnpm dev Ada` to exercise this path.

## Desktop account access

- The [TypeScript account controller](./apps/desktop/src/lib/account/session.ts) uses the [desktop Better Auth client](./packages/auth/src/client/desktop.ts) for device authorization and bearer sessions. The public desktop entry has no browser singleton, so a bundled WebView can initialize from its explicit HTTP(S) origin. The controller keeps the device code and temporary credentials in WebView memory. Only a public account status and display identity reach React. Keep the WebView free of remote scripts, untrusted HTML and credential logging.
- The [native host](./apps/desktop/src-tauri/src/webview.rs) validates one public web origin at startup. It sets the main window's user agent to `Kipivo-Desktop/<version>` and limits network access to the four authentication paths. Session management uses the user agent for the device label only.
- The [device client](./apps/desktop/src/lib/account/device.ts) requests a code for `kipivo-desktop`. The Tauri opener accepts only the configured site's `/device?user_code=` URL with eight valid code characters. The [verification page](./apps/web/src/routes/device.tsx) runs in the system browser. Its signed-in user must review and explicitly approve or deny the request.
- The [API origin check](./apps/api/src/desktop.ts) accepts cookie-free device requests and bearer-authenticated session checks and sign-outs from the known desktop origins. It permits the Vite development origin only for a loopback website. Browser approval and RPC writes retain their same-origin checks. Better Auth verifies the session.
- The [credential commands](./apps/desktop/src-tauri/src/account.rs) load, provisionally save, confirm and conditionally delete a token scoped to the application ID and web origin. The host serializes keyring operations across running instances. A provisional marker inside the credential store keeps unconfirmed saves out of restored sessions across WebView reloads and native restarts. Sign-out targets the session the user saw. JavaScript can read the token via IPC. The client never puts credentials in browser storage, URL parameters or React state. An unreadable store or failed provisional write permits an in-memory session. Cancellation, refresh and sign-out are described in the [runtime design](./docs/local-runtime.md#account-cancellation).

## Web and API

1. [TanStack Start](./apps/web/src/routes) renders the web app. Browser calls to `/api/*` pass through a [server-side proxy](./apps/web/src/server/api-proxy.server.ts) to a configured API origin. The proxy reuses validated configuration until the upstream or trusted peers change. It derives headers, cookies and client identity independently for each request. The web proxy and API use [the same address resolver](./packages/auth/src/proxy.ts) to supply Better Auth with a single client IP. Each service has its own list of [trusted peers](./docs/database.md#client-addresses-and-rate-limits).
2. [Nitro and Vite](./apps/api/vite.config.ts) serve the Node.js API. [Hono](./apps/api/src/app.ts) handles `GET /api/health`, delegates `/api/auth/*` to Better Auth, and routes `/api/rpc/*` to [oRPC](./apps/api/src/rpc.ts). Preserve the origin and CSRF checks on writes.
3. The shared [API contract](./packages/contract/src/api.ts) defines the data crossing the network. For example, `authCapabilities` exposes configured social providers and email availability without leaking secrets; `me` resolves the session from request headers and returns the viewer's ID, name, email, verification state, and whether a password is set; `sessions.*` lists active sessions without raw session tokens and revokes owned sessions; `account.setPassword` lets passwordless accounts add a password. Every procedure derives the caller's identity from the verified session.
4. [Better Auth](./packages/auth/src/server.ts) persists account data through the [Drizzle schema](./packages/db/src/schema.ts) in PostgreSQL. It supports email/password sign-in, optional GitHub/Google OAuth with encrypted OAuth tokens and same-email account linking (preventing unlinking the last login method), optional email verification, password reset (revoking existing sessions), and hashed one-time magic links. The API validates configuration with Voidmix Env and owns connection startup and shutdown. Voidmix Drizzle provides the PostgreSQL client and isolated PGlite databases for local development and tests. Run migrations explicitly against a designated PostgreSQL database.

## Localization

The [i18n package](./packages/i18n) uses `@voidmix/intl` with English (`en`) and Simplified Chinese (`zh-CN`). The root entry exports locale settings and the `Locale` type without loading React or message catalogs.

- Web pages call `useTranslations("common")` from `@kipivo/i18n/web`. Only web `*.server.ts` modules import `@kipivo/i18n/server`. The [root route](./apps/web/src/routes/__root.tsx) passes the request locale to the [web provider](./packages/i18n/src/web.ts) so the HTML and first client render agree.
- The web provider rechecks the cookie after hydration and when the browser restores a page from history. Local storage notifies other tabs. Receiving tabs apply the latest choice without writing it back.
- Desktop chat calls `useTranslations("app")` from `@kipivo/i18n/desktop`. Static catalogs support offline rendering without a separate preload.
- Each [locale directory](./packages/i18n/src/messages) contains `shared.json` for language and appearance labels, `common.json` for the web app, and `app.json` for desktop. Both apps import their JSON statically and load only the namespaces they use.
- The [type generator](./packages/i18n/scripts/generate.mjs) preserves English string literals in local declarations so TypeScript can infer ICU arguments. Voidmix checks translated keys during type checking and audits placeholders, formats, and tags during tests.
- Pass translated labels, the selected locale, and a change callback into shared UI components. The application owns the locale preference. `@kipivo/ui` stays independent of message catalogs.

## Workspace dependencies

The table shows allowed production dependencies in the current workspace. TypeScript package names omit the `@kipivo/` prefix. Application entry points never depend on one another.

| Unit                     | Responsibility                                                      | Allowed workspace dependencies                                                       |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `apps/api`               | HTTP routes, RPC handlers, runtime settings, database lifecycle     | `auth/server`, `auth/proxy`, `contract/api`, `db`                                    |
| `apps/cli`               | Command-line input and output                                       | `client`, `contract`                                                                 |
| `apps/desktop`           | Local conversation UI, Tauri IPC, and Vite assets                   | `auth/client/desktop`, `client`, `i18n`, `i18n/desktop`, `ui`                        |
| `apps/web`               | Public web pages, account flow, and API forwarding                  | `auth/client`, `auth/proxy`, `contract/api`, `i18n`, `i18n/web`, `i18n/server`, `ui` |
| `packages/auth`          | Separate Better Auth web, desktop and server exports                | `db` on the server                                                                   |
| `packages/client`        | Runtime-independent client operations                               | `contract`                                                                           |
| `packages/contract`      | Network schemas and typed oRPC clients                              | None                                                                                 |
| `packages/db`            | PostgreSQL schema, migrations, and test database factory            | None                                                                                 |
| `packages/i18n`          | Locale configuration, request helpers, and per-app message catalogs | None                                                                                 |
| `packages/tsconfig`      | Shared strict TypeScript presets                                    | None                                                                                 |
| `packages/ui`            | Voidmix components, Kipivo branding, themes, and Vite integration   | None                                                                                 |
| `apps/desktop/src-tauri` | Rust window host, native sessions and IPC                           | `kipivo-agent`                                                                       |
| `crates/agent`           | Provider interface, Codex process management and event parsing      | None                                                                                 |

Use `@kipivo/tsconfig` as a development dependency. Keep Tauri calls in the desktop app, server adapters out of browser modules, and app-specific state out of shared UI. The Vite configuration consumes `@kipivo/ui/vite` separately from the runtime components. The root [Cargo workspace](./Cargo.toml) manages native packages and one lockfile. Put additional independent Rust libraries under `crates/<name>` when they have an actual consumer.

The [Vitest workspace](./vitest.config.ts) keeps application build plugins out of unit and integration tests. Declare Vitest as a development dependency in packages with tests. Test files and helpers in `src/test-support/` may use Node.js APIs. Keep those helpers out of runtime modules and public package exports. The [API test fixture](./apps/api/src/test-support/database.ts) owns a disposable database per test.

## Boundaries for future components

Apply these rules when introducing the corresponding features. Leave placeholder packages out of the workspace.

- **CLI commands** access services through the client. The CLI and client may use `link` and `protocol` when those packages exist. Keep Core, Storage, and database dependencies out of the CLI. Only `apps/cli/src/commands/serve.ts` may load `@kipivo/daemon`, and it must use a dynamic import so other commands can start without loading the host.
- **Local Core** owns workspace business state. Its only dependency is `@kipivo/protocol`. Core accesses storage, clocks, execution, and networking through interfaces in `ports/`. The daemon wires up the implementations. The runner must never write to business tables.
- **The protocol layer** stays independent of other workspace packages and host runtimes. When introducing a cross-language runner, define its messages in `@kipivo/protocol/runner`. Update shared fixtures and Rust types alongside message changes.
- **The web portal** can add public pages and device management without gaining access to workspace content or local private keys.
- **Project skills** provide instructions for coding assistants. If the product later runs skill scripts, isolate file, terminal, and process operations in the runner and preserve the caller's policy and approval checks.

## Changing a dependency

1. Decide which package owns the behavior. Share it through public exports. Avoid relative imports into another package's `src` directory.
2. Declare the dependency with `workspace:*` in the consumer's `package.json`. When adding a workspace unit or changing its boundaries, update the [dependency matrix](./scripts/architecture-checks/run.mjs) and add regression tests.
3. Run `pnpm check:arch`, then `pnpm check`. The check inspects package names, dependency declarations, public exports and statically identifiable imports under `src`. The [shared resolver](./scripts/architecture-checks/resolve.mjs) follows directory entries, extension aliases and symlinks. Keep server-only helpers in the server entry or directory. The web root route may import `readRequestLocale` for its server function, and the API route may import `proxyToApi` for its server handlers. Tests may use Node.js testing utilities.
4. [Desktop boundaries](./scripts/architecture-checks/desktop.mjs) assign each adapter to its matching feature. The agent adapter belongs to chat. Features share the runtime detector. The desktop account adapter owns the auth client and credential store. Its entry point exposes operations and public status to React. Compose features in `src/main.tsx`. Only generated code may import Tauri's `invoke`.
5. For native changes, run `pnpm check:desktop`. It checks generated bindings, the [Cargo policy](./scripts/architecture-checks/native.mjs) and [host module boundaries](./apps/desktop/src-tauri/src/architecture.rs). When commands, events or public IPC errors change, [regenerate the bindings](./docs/desktop.md#generate-ipc-bindings) and update the [IPC examples](./apps/desktop/contracts/ipc.json) and both languages' tests. Every registered command and every variant of the public enums needs an example.
