# Kipivo

**English** · [简体中文](README.zh-CN.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

Kipivo is an open-source, local-first AI engineering control plane. Dispatch coding agents to your trusted local machine (or an optional cloud sandbox), stream execution evidence, checks, and diffs in real time, and review or approve merges from **Web, Desktop, or Mobile**.

---

## How It Works

```text
Web / Desktop / Mobile / IM (Telegram · Slack · Discord · Feishu)
                            │
                            ▼  oRPC + SSE + Better Auth (Passkey / 2FA)
        Control Plane (Bun · Hono · PostgreSQL 17 · Redis 7)
                            │
              ┌─────────────┴─────────────┐
              ▼  Authenticated WS         ▼  Optional Hosted Sandbox
   Local Runner (kipivod, Rust)      Fly / Docker Sandbox
   • Isolated git worktrees          • Encrypted volumes
   • .kipivo.toml checks @ base_sha  • Human browser takeover
   • Zero executable server fields   • Idle suspend & resume
```

---

## Key Capabilities

- **Local-First Proof-of-Work**: `kipivod` (Rust) runs coding agents inside isolated git worktrees under `~/.kipivo/worktrees/`, evaluates `.kipivo.toml` checks from `base_sha`, streams raw terminal logs & step timings, and delivers changes locally via `squash`, `rebase`, `merge`, or `keep_branch` with checkpoint restore.
- **Interactive Review & Control**: Three dispatch modes (`Run`, `Analyze`, `Wait for Go`), split/unified Diff with inline rejection comments, AI conflict resolution, live `Steer` / `Queue`, in-flight interactive approvals (Permission Diff, Question, Plan), non-blocking Subagents, and Terminal Agent Hooks (`Away` mode).
- **Multi-Platform Native Experience**:
  - **Web**: TanStack Start SSR console with Airy Precision light/OLED-dark themes, `Cmd+K` palette, Prompt Links (with private short links for oversized prompts), and a 6-section Settings center.
  - **Desktop (Tauri 2)**: Bundled local daemon lifecycle, native repo binding, Spotlight-style quick dispatch (`Cmd/Ctrl+Shift+K`), clipboard/screenshot attach, and pending-review tray menu.
  - **Mobile (Expo)**: 4-tab native navigation, voice dispatch drafts, Share Sheet prefill, Android ongoing progress notifications, offline draft queue & cached diffs, and push-to-review actions.
- **Automation & Integrations**: Multi-IM channels (Telegram, Slack, Discord, Feishu), signed inbound Webhooks, OAuth 2.1 MCP server (`/mcp`), GitHub/Linear/Jira Issue two-way sync, curated Connector/Skill catalog, Routines, and Workspace-scoped Memory.
- **Team & Production Ready**: Multi-workspace RBAC (`owner` / `maintainer` / `member`), Passkey + 2FA, sensitive-path & `auto` approval policies, usage dashboard with 80%/100% budget alerts, optional Stripe + Credits billing, controlled `/ops` admin console, Prometheus `/metrics`, and `evlog` structured telemetry.

---

## Quick Start

### 1. Local Development

Prerequisites: [Bun](https://bun.sh) (version pinned in `package.json`), [rustup](https://rustup.rs) (toolchain pinned in `rust-toolchain.toml`), and Docker Compose.

```sh
git clone https://github.com/kipivo/kipivo.git
cd kipivo
bun install --frozen-lockfile
bun run lefthook install
docker compose up -d --wait
bun run db:migrate
KIPIVO_DEV_LOGIN=1 bun run dev
```

Local PostgreSQL 17 and Redis 7 bind only to `localhost` (dev credentials: user/password/db `kipivo`). Run the full quality gate before submitting changes:

```sh
bun run check
```

### 2. Connect a Local Runner (CLI)

Install the prebuilt CLI from GitHub Releases (macOS / Linux):

```sh
curl -fsSL https://github.com/kipivo/kipivo/releases/download/cli-v0.0.1-alpha.1/install.sh | sh -s -- kipivo/kipivo cli-v0.0.1-alpha.1
```

Then enroll your machine, link a repository, and start the daemon:

```sh
kipivo login --api https://your-kipivo-domain.example
cd /path/to/your/repo
kipivo link
kipivo daemon
```

For diagnostics and log tailing on the Runner machine:

```sh
kipivo doctor --json
kipivo logs --follow
```

### 3. Self-Hosting & Production Deployment

- **Docker Compose + Caddy (single host)**: [infra/selfhost/README.md](infra/selfhost/README.md)
- **Railway (managed multi-service)**: [infra/railway/README.md](infra/railway/README.md)
- **Mobile dev & release builds**: [apps/mobile/README.md](apps/mobile/README.md)

---

## Repository Layout

| Path                | Description                                                                |
| ------------------- | -------------------------------------------------------------------------- |
| `apps/api`          | Control plane (Bun, Hono, oRPC, Drizzle ORM, Better Auth, Postgres, Redis) |
| `apps/web`          | Web application (TanStack Start SSR, marketing/legal/auth + `/console`)    |
| `docs`              | Standalone static docs site (`docs.kipivo.com`, TanStack Start + Fumadocs) |
| `apps/desktop`      | Desktop application (Tauri 2 + shared web console)                         |
| `apps/mobile`       | Mobile application (Expo / React Native)                                   |
| `crates/runner`     | Local execution engine (`kipivod`), git worktrees, executors, WS client    |
| `crates/cli`        | `kipivo` CLI (`login`, `link`, `daemon`, `doctor`, `logs`, `backup`)       |
| `packages/protocol` | Shared Zod contracts, run state machine, and Runner WS wire fixtures       |
| `packages/client`   | Platform-agnostic oRPC + SSE client and TanStack Query helpers             |
| `packages/i18n`     | Bilingual (`en` / `zh`) Paraglide message catalog                          |
| `packages/ui`       | Shared Web/Desktop UI primitives (`@base-ui/react`, Tailwind v4, `motion`) |
| `packages/blocks`   | Shared Web/Desktop console workflows (Bots, Diff review, Settings, Inbox)  |
| `infra/`            | Self-host Compose/Caddy, Railway deployment guides, sandbox runtime        |

---

## Documentation

- [Architecture](ARCHITECTURE.md) — system boundaries, state machines, security model, and WS protocol
- [Engineering Constraints](AGENTS.md) — repository rules, package layering, and quality gates
- [Design System](DESIGN.md) — Airy Precision tokens, typography, motion, and accessibility
- [Roadmap & Milestones](PLAN.md) — completed milestones (`M0–M25`), release checklist, and RFCs
- [API Guide](apps/api/README.md) · [Client SDK](packages/client/README.md)
- [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md)

---

## License

Kipivo is open-source software licensed under the [Apache License 2.0](LICENSE).
