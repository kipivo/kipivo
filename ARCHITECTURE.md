# Kipivo Architecture

Kipivo dispatches tasks to runners and delivers execution events, check results, and diffs for human review. The control plane persists tasks, run progress, and approval intent; runners execute, check, and merge inside bound repositories; all clients consume the same protocol.

## Monorepo Dependencies & Responsibilities

Arrows indicate source dependency directions; sibling apps do not depend on one another.

```mermaid
flowchart TD
  shells["apps/web · apps/desktop"] --> chat["packages/chat"]
  shells --> blocks["packages/blocks"]
  chat --> blocks
  chat --> diff["packages/diff"]
  chat --> ui["packages/ui"]
  chat --> i18n["packages/i18n"]
  chat --> client["packages/client"]
  chat --> protocol["packages/protocol"]
  blocks --> diff
  blocks --> ui
  blocks --> i18n
  blocks --> client
  blocks --> protocol
  diff --> ui
  diff --> i18n
  diff --> client
  diff --> protocol
  ui --> icons["packages/icons"]
  ui --> tokens["packages/tokens"]
  docs["docs"]
  mobile["apps/mobile"] --> client
  mobile --> i18n
  mobile --> icons
  mobile --> tokens
  mobile --> protocol
  client --> protocol
  i18n --> protocol
  api["apps/api"] --> protocol
  api --> agentRuntime["packages/agent-runtime"]
  agentRuntime --> protocol
  api --> db["packages/db"]
  tools["Server scripts & tests"] --> db
  db --> protocol
  api --> env["packages/env"]
  db --> env
  webServer["Web server & dev proxy"] --> env
  cli["crates/cli"] --> runner["crates/runner"]
```

## Core Principles

- **Separation of control plane and execution.** `apps/api` persists business state and orchestrates tasks and approvals. Runners execute Git projects in isolated worktrees inside bound repositories, or execute non-Git local directory projects (`project_kind = "directory"`) directly inside bound local folders, reporting events and artifacts. Cloud Sandboxes reuse the same runner protocol and approval pipeline for Git projects.
- **Task coordination in the control plane.** `apps/api/src/coordination` tracks Bot work using persisted Tasks and Runs. Results follow the originating work across conversation turns so a Bot can handle another request while its earlier work completes. Bot dispatch and approval rules govern new work.
- **Workspace as the authorization boundary.** The control plane validates reads, writes, file access, and realtime subscriptions by workspace membership and role. Memory supplies reference context, while tool execution and merges remain governed by workspace approval rules.
- **Protocol-enforced state.** `protocol` defines TypeScript contracts and valid Run state transitions. The control plane handles concurrent transitions via `transitionRun()`, and all three clients share the same API contract.
- **Local control over execution paths and checks.** Runners resolve and verify repository or directory paths solely from local bindings. Git projects read check config from `base_sha`; directory projects read `.kipivo.toml` from the bound directory before the executor starts. `run.start` from the control plane contains only protocol-declared fields.
- **Layered shared packages.** Shared packages are managed in three layers: platform-agnostic, Web-only rendering, and server foundation. New shared packages require at least two real consumers or a clear dependency isolation need. Web and Desktop load `chat` from Bot and Activity routes and use `diff` through `chat` and `blocks` to isolate virtualized review, timeline, and Markdown rendering. The API uses `agent-runtime` to isolate the agent SDK, prompt compilation, and tool loops so their tests can run without control-plane services.

## Mobile Run review and internal previews

Mobile keeps the review workflow in React Native. A full-screen, read-only Expo DOM component receives one parsed diff file for windowed scrolling and line navigation. This isolates the WebView to the large-file reader while sharing the protocol parser across clients. Internal iOS preview builds generate a Live Activity extension with Expo Widgets to validate lock-screen progress on devices. The prototype uses foreground Run data and a system timer.

## Web Browser Authentication

The public landing page `/` guides visitors to sign in or sign up via header and footer links. Browser authentication lives in the pathless `src/routes/(auth)/` route group (`/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/two-factor`, `/desktop-sign-in`, `/mobile-sign-in`, `/oauth/consent`). Signed-in visitors can still access `/` and navigate into the console via links.

## Architecture Guides

`architecture/` contains internal repository architecture docs. Public product documentation is published by the standalone Fumadocs site in `docs/`.

| Topic                                                                         | Contents                                                                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [Monorepo and Clients](architecture/monorepo-and-clients.md)                  | App/package responsibilities, dependency rules, env config, client routes, and i18n.          |
| [Data Model and Storage](architecture/data-and-storage.md)                    | Core tables, workspace RBAC, files & artifacts, data export, search, and notifications.       |
| [Bots and Automation](architecture/bots-and-automation.md)                    | Bot chat & execution, approvals, subagents, Routines, Memory, and IM channels.                |
| [Run Lifecycle and Runner Protocol](architecture/runs-and-runner-protocol.md) | State machine, Runner WebSocket messages, dispatch & replay, and terminal hooks.              |
| [Local Security Boundary and Merge](architecture/local-security-and-merge.md) | Local repo bindings, worktree isolation, checks, merge strategies, and checkpoint restores.   |
| [Client API and Authentication](architecture/client-api-and-auth.md)          | oRPC, SSE, voice transcription, Web/Desktop/Mobile/CLI auth, rate limits, and account data.   |
| [Integrations](architecture/integrations.md)                                  | Webhooks, Issue sync, Prompt Links, MCP, and Skill imports.                                   |
| [Cloud Sandbox and Billing](architecture/sandbox-and-billing.md)              | Persistent Computers, browser takeover, hosted plans & Credits, model credentials, & budgets. |
| [Deployment and Operations](architecture/deployment-and-operations.md)        | Self-hosting, client releases, health checks, usage, ops audit, and observability.            |
