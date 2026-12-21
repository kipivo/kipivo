# Kipivo architecture

Kipivo has four entry points. The CLI executes TypeScript with Node.js. The Tauri desktop app runs a local coding agent. The web app and API provide account access. Account requests and local workspace operations follow separate paths.

## Desktop and CLI

- The desktop React app runs in a Tauri WebView. The [Rust host](./apps/desktop/src-tauri) owns native dialogs, the selected working directory, and conversation state. The page requests specific operations through Tauri IPC. It cannot choose an executable or supply arbitrary command arguments.
- The [agent crate](./crates/agent) launches the installed Codex CLI with a read-only sandbox. It sends the prompt over standard input and parses JSON events. The Rust host owns thread identifiers, cancellation, and the lifetime of the active request. Only public events cross the bridge into the [transcript reducer](./packages/client/src/agent.ts). Keep raw process output, private reasoning, and credentials out of the UI and logs.
- The desktop shell loads bundled assets without a development server. Browser preview supports UI work. Starting a conversation requires the native host and a configured Codex installation. A local CLI may still contact its model provider. Workspace data does not travel through Kipivo's account API.
- The CLI parses arguments, calls the runtime-independent client package, and prints the result. Run `pnpm dev Ada` to exercise this path.

## Desktop account access

- The [native account host](./apps/desktop/src-tauri/src/account.rs) connects to the web origin configured at build time. The WebView can request `start_sign_in`, `cancel_sign_in`, `account_status` and `sign_out`. None accepts a URL, token or arbitrary request. The account path never reads the workspace or the Codex login.
- [Better Auth device authorization](https://better-auth.com/docs/plugins/device-authorization) issues a short user code and a private device code for `kipivo-desktop`. Code requests must use JSON and omit both `user_id` and `scope`. The host opens the [verification page](./apps/web/src/routes/device.tsx) with the user code. The page reuses the existing account flow and requires an explicit decision after the authenticated browser claims the request.
- The host allows one exchange per pending code at a time, respects its deadline and backs off on transient failures. Cancellation interrupts code issuance or discards the pending request. If an exchange completes after cancellation, the host attempts to revoke the session without installing it.
- The host keeps the independent session token in the OS credential store under the app ID and web origin. A rejected write leaves a temporary session in native memory only. Only the public code, verification address, retry timing, status and display identity cross IPC. The host checks the bearer session with Better Auth and revokes it on sign-out. Browser cookies remain separate. No remote page loads inside Tauri.
- The [API origin check](./apps/api/src/desktop.ts) accepts cookie-free device requests and bearer-authenticated session checks and sign-outs from the known desktop origins. It permits the Vite development origin only for a loopback website. Browser approval and RPC writes retain their same-origin checks. Better Auth verifies the session.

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
| `apps/desktop`           | Local conversation UI, Tauri IPC, and Vite assets                   | `client`, `i18n`, `i18n/desktop`, `ui`                                               |
| `apps/web`               | Public web pages, account flow, and API forwarding                  | `auth/client`, `auth/proxy`, `contract/api`, `i18n`, `i18n/web`, `i18n/server`, `ui` |
| `packages/auth`          | Separate Better Auth browser and server exports                     | `db` on the server                                                                   |
| `packages/client`        | Runtime-independent client operations                               | `contract`                                                                           |
| `packages/contract`      | Network schemas and typed oRPC clients                              | None                                                                                 |
| `packages/db`            | PostgreSQL schema, migrations, and test database factory            | None                                                                                 |
| `packages/i18n`          | Locale configuration, request helpers, and per-app message catalogs | None                                                                                 |
| `packages/tsconfig`      | Shared strict TypeScript presets                                    | None                                                                                 |
| `packages/ui`            | Voidmix components, Kipivo branding, themes, and Vite integration   | None                                                                                 |
| `apps/desktop/src-tauri` | Rust window host and native commands                                | `kipivo-agent`                                                                       |
| `crates/agent`           | Codex process management and event parsing                          | None                                                                                 |

Use `@kipivo/tsconfig` as a development dependency. Keep Tauri calls in the desktop app, server adapters out of browser modules, and app-specific state out of shared UI. The Vite configuration consumes `@kipivo/ui/vite` separately from the runtime components. The root [Cargo workspace](./Cargo.toml) manages native packages and one lockfile. Put additional independent Rust libraries under `crates/<name>` when they have an actual consumer.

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
3. Run `pnpm check:arch`, then `pnpm check`. The architecture check inspects package names, dependency declarations, public exports, and statically identifiable imports and re-exports under `src`. Tests may use Node.js testing utilities. Use `pnpm check:desktop` to check the Rust workspace.
