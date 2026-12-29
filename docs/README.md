# Kipivo documentation

Start with the [public guides](../apps/docs/content/docs/index.mdx) for everyday use. The references below explain how the checkout, packaged programs and services behave.

```text
docs/
├── README.md
├── cli.md                      # Single Rust CLI (`crates/cli`), `serve` daemon, and Linux/macOS/Windows builds
├── desktop/
│   ├── architecture.md         # Desktop broker ownership, threat model, persistence, Git/patches, and limits
│   ├── agent-runtime.md        # Turn lifecycle, tools, model protocols, recovery, paging, and JIT guidance
│   └── releases.md             # Go/Rust build rules, `bun run cli`, CI, packaging, and bundle verification
├── services/
│   └── database-and-api.md     # PostgreSQL, Better Auth, OAuth/email, preference sync, OpenAPI, and `/llms.txt`
├── adr/
│   ├── README.md               # ADR lifecycle, index, and authoring rules
│   └── 0001..0012-*.md         # Numbered architectural decisions (see ADR-0012 for current Rust Core + Go Broker)
└── design/
    └── run-identity.md         # Run IDs, cancellation protocol, and retry isolation
```

## Start here

- [Use the Rust CLI and local `serve` daemon](./cli.md)
- [Install or upgrade the desktop app](./desktop/releases.md#install-or-upgrade)
- [Open a project and choose a model](../README.md#start-here-desktop)
- [Check DeepSeek web search and key selection](./desktop/agent-runtime.md#deepseek-web-search)
- [Connect Codex, Pi CLI, or an ACP agent](../README.md#connect-local-tools)
- [Workspace architecture and module boundaries](../ARCHITECTURE.md)

## Before changing data or permissions

| Situation                                       | What to check first                                                                                                                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The installed app looks empty after development | Check the [active profile](./desktop/architecture.md#persistence-and-isolation) before replacing or resetting anything.                                                                       |
| You want to stop saving chats                   | [Deleting history](../apps/docs/content/docs/desktop.mdx#saved-chats) clears saved chats. Reopen original folders to recover drafts and edits before closing the window or changing accounts. |
| You are adding a keyless local model            | Omit the key for a [local server](./cli.md#local-server). Adding a connection keeps your [existing default](./cli.md#select-a-connection).                                                    |
| You are switching CLI providers                 | A [change of connection](./cli.md#switch-models-during-a-conversation) clears the conversation and restores read-only access. Check the project and custom instructions before sending.       |
| You want a scheduled job to stop                | [Pause the routine and cancel any active run](../apps/docs/content/docs/tasks.mdx#finding-results). Work explicitly approved for sign-out or exit can keep running.                           |
| You are about to apply a database migration     | Verify the [selected database](./services/database-and-api.md#check-service-settings). An exported `DATABASE_URL` wins. Conflicting development files block file-based migrations.            |

## Desktop & Rust Core (`docs/desktop/`, `docs/cli.md`)

- [Rust CLI & local WebSocket core (`docs/cli.md`)](./cli.md) — `kipivo serve` (`127.0.0.1` + `serve-token`), SQLite WAL storage (`kipivo.sqlite3`), task and routine records, FTS5 chat search and single-binary builds. The desktop service runs scheduled jobs.
- [Desktop architecture, persistence, and limits](./desktop/architecture.md) — MyGo WebView broker boundaries (`internal/corews`), local storage (`0600`/`0700`), Git status & patch review, and runtime limits.
- [Desktop agent runtime](./desktop/agent-runtime.md) — streaming turn lifecycle across 4 LLM protocols (OpenAI Chat/Responses, Anthropic, Gemini), secret masking, recovery, spill paging, and JIT `AGENTS.md`.
- [Desktop builds, releases, and verification](./desktop/releases.md) — `CGO_ENABLED=0` Go + Rust toolchain setup, `bun run cli` automation, CI, macOS/Windows packaging, and bundle verification.

## Web, API, and Database (`docs/services/`)

- [PostgreSQL, authentication, preference sync, and OpenAPI](./services/database-and-api.md) — in-memory PGlite, Docker Compose, production PostgreSQL & Better Auth, OAuth/email, `user_preferences` sync, oRPC OpenAPI (`/api/v1/*`, `/api/openapi.json`), and `/llms.txt`.

## Architecture Decisions (`docs/adr/`)

- [ADR index and lifecycle](./adr/README.md) — full index of numbered ADRs (`ADR-0001` through `ADR-0012`).
- [ADR-0012: Rust CLI core and Go desktop broker](./adr/0012-rust-cli-core-and-go-desktop-broker.md) — the shared Rust model loop, project tools and CLI storage, plus Go ownership of desktop permissions, local stores and scheduled execution.

## Design Notes (`docs/design/`)

- [Run identity and cancellation](./design/run-identity.md) — how Kipivo distinguishes retries at the same workspace revision.

## Reference projects

### [Alma](https://github.com/yetone/alma)

See Alma's [Go desktop app](https://github.com/yetone/alma/tree/f5aa15063f3ccd4aca5df718782bdd7684e12d73/desktop-native) for how it presents multiple agents in one workbench. Review its [MyGo patches](https://github.com/yetone/alma/blob/f5aa15063f3ccd4aca5df718782bdd7684e12d73/desktop-native/third_party/mygo.patch) when investigating native window behavior. Its [postmortems](https://github.com/yetone/alma/tree/main/postmortem) suggest specific regression tests.

- **Local tools** — Can a running desktop app [find Codex after installation on Windows](https://github.com/yetone/alma/blob/f5aa15063f3ccd4aca5df718782bdd7684e12d73/postmortem/587-codex-installed-but-not-found-on-windows.md) without a restart?
- **Agent sessions** — How does the app [identify a Pi session in a custom directory](https://github.com/yetone/alma/blob/f5aa15063f3ccd4aca5df718782bdd7684e12d73/postmortem/717-which-pi-is-this.md) or [avoid resuming an idle ACP session twice](https://github.com/yetone/alma/blob/f5aa15063f3ccd4aca5df718782bdd7684e12d73/postmortem/727-reopening-an-agents-chat-resumed-it-twice.md)?
- **Sidebar performance** — Can the sidebar [show which chats are active](https://github.com/yetone/alma/blob/f5aa15063f3ccd4aca5df718782bdd7684e12d73/postmortem/762-the-sidebar-asked-every-chat-who-was-working.md) without scanning every subtask for each chat?

### [Mako](https://github.com/BiuBiuHu/mako)

See [how Mako owns a run](./design/run-identity.md#how-mako-owns-a-run) for its Rust agent loop, tool approvals, cancellation and recovery after a stream interruption.
