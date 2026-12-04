# Kipivo Master Plan & Sequential Roadmap

> **Single Source of Truth**:
>
> - **Current architecture, data model, state machines, and protocols**: see [ARCHITECTURE.md](ARCHITECTURE.md).
> - **Engineering constraints, dependency boundaries, and local security rules**: see [AGENTS.md](AGENTS.md).
> - **Design system and visual standards**: see [DESIGN.md](DESIGN.md).
> - **This file (`PLAN.md`)**: tracks overall project status, the archived milestone index, and active execution roadmaps ordered by dependency.

---

## 1. Current Status Overview

- **Completed and merged into `main`**: `M0 – M27` (full Proof-of-Work loop, unified three-client auth and Console 4-Tab architecture, local `kipivod` redacted rolling logs & `kipivo doctor`, Desktop native repo binding, auto-complete on empty diff `completed`, `keep_branch` delivery, isolated checkpoint restore, non-blocking subagents, inline diff review comments, three merge strategies with one-click conflict resolution, raw terminal logs & stage timings, visual before/after previews, read-only AI pre-review, Memory/Skill suggestions, three-tier dispatch flows, three in-run interactive approvals with rejection notes, live `Steer`/`Queue`, terminal agent hooks `Away` mode & lock-screen quick approvals; Wave 3 inbound signed webhooks, OAuth 2.1 reverse MCP Server, Mobile voice dispatch, workspace `/files` library, multi-IM channel registry & isolated guest Q&A, full-text search, notification inbox & snooze, Bot templates, quiet Routines, `/` snippets, authorized workspace export & master-key rotation; Wave 4 team workspaces & RBAC, Passkey/2FA & sensitive-path/`auto` smart approvals, Prometheus `/metrics`, elastic cloud Fly Sandbox & Stripe/Credits billing, user usage dashboard & 80%/100% alerts, gated `/ops` console & `evlog`/optional PostHog/SLO observability; Wave 5 Desktop floating composer & tray review badge, Prompt Links with 8 KiB private short links, Mobile persistent progress/Share Sheet/offline drafts & diff cache, Runner label heterogeneous routing, two-way Issue sync & curated Connector directory; Wave 6 release-grade Airy Precision design system, lightweight `motion` foundation, public marketing/docs/auth surface, Agent Inbox & Diff Review polish, 6-section Settings center, shared `<Select>` standardization, Mobile visual alignment; plus post-M25 [M26 proactive runtime hardening](plans/m26-proactive-runtime-hardening.md) and [M27 monorepo package modularization](plans/m27-package-modularization.md) extracting `@kipivo/diff`, `@kipivo/chat`, and `@kipivo/agent-runtime`).
- **Next execution steps**:
  1. Execute **Wave 7 Inflection Point 1 (`M28 – M29`)** from [plans/wave-7-agent-ide-roadmap.md](plans/wave-7-agent-ide-roadmap.md): upgrade Kipivo Desktop & Web console into a **Local-first, split-pane Agent IDE** with persistent Rust PTYs and dual-track Chat ↔ Terminal switching ([M28 spec](plans/m28-workbench-split-panes-local-first.md));
  2. Execute [plans/release-beta.md](plans/release-beta.md) (`R1–R4`): final real-device acceptance on the Agent IDE + Control Plane hybrid, performance stress testing, and public Beta packaging/distribution;
  3. Execute **Wave 7 Inflection Point 2 (`M30 – M32`)**: local preview + Design Mode + Vercel `agent-browser` + mobile emulators (`M30`), transparent `SOUL.md`/`MEMORY.md` Bot Homes + zero-deploy SSH `kipivod` hosts + CLI-first orchestration + [RFC-5](plans/backlog-rfcs.md#rfc-5-remote-git-hosting-pr--mr-delivery-github-pr--gitlab-mr--bitbucket--forgejo) remote PRs (`M31`), and build-less declarative TSX plugins + engineering harness hardening (`M32`).

---

## 2. Active Roadmap (`Wave 7 · M28–M32` & `R1–R4`)

> Complete each milestone with `bun run check` fully green and merged to `main` before starting the next. Any milestone that adds packages, changes state machines, or extends the Runner WS protocol must update [ARCHITECTURE.md](ARCHITECTURE.md), [.oxlintrc.json](.oxlintrc.json), and `packages/protocol/fixtures/ws-messages.json` first.

### Wave 7: Local-First Agent IDE Evolution (`M28 – M32`)

Master architecture & sequencing blueprint: [plans/wave-7-agent-ide-roadmap.md](plans/wave-7-agent-ide-roadmap.md) · Dual homepage redesign plan (`/` & `/console`): [plans/wave-7-homepage-redesign.md](plans/wave-7-homepage-redesign.md).

| Step | Phase     | Plan                                                                                                                                                                            | Core Deliverables                                                                                                           |
| :--: | :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------- |
|  1   | **M28**   | [plans/m28-workbench-split-panes-local-first.md](plans/m28-workbench-split-panes-local-first.md)                                                                                | `@kipivo/workbench` split panes + docked Diff/Pre-Review, worktree `[setup]` & port discovery, Local-first `kipivod` SQLite |
|  2   | **M29**   | [plans/wave-7-agent-ide-roadmap.md](plans/wave-7-agent-ide-roadmap.md#m29-persistent-rust-pty-daemon-dual-track-chat--terminal-switching--ai-vault)                             | Rust `portable-pty` + VT daemon, `@kipivo/terminal`, Chat ↔ Terminal switch, AI Vault & handoff, local subscription usage   |
| Gate | **R1–R4** | [plans/release-beta.md](plans/release-beta.md)                                                                                                                                  | Live production E2E verification, 1-week dogfooding, stress/security audit, public Beta                                     |
|  3   | **M30**   | [plans/wave-7-agent-ide-roadmap.md](plans/wave-7-agent-ide-roadmap.md#m30-local-preview-browser-design-mode-vercel-agent-browser--mobile-emulators)                             | Local Dev Proxy `<iframe>` + Design Mode (React Fiber), Vercel `agent-browser` (`--cdp`), iOS/Android emulators             |
|  4   | **M31**   | [plans/wave-7-agent-ide-roadmap.md](plans/wave-7-agent-ide-roadmap.md#m31-transparent-bot-homes-soulmd--memorymd-zero-deploy-ssh-hosts-cli-first-orchestration--remote-pr-loop) | Transparent `SOUL.md`/`MEMORY.md` Bot Homes, zero-deploy SSH `kipivod`, CLI-first self-orchestration, RFC-5 remote PR/CI    |
|  5   | **M32**   | [plans/wave-7-agent-ide-roadmap.md](plans/wave-7-agent-ide-roadmap.md#m32-build-less-declarative-tsx-plugin-system--engineering-harness-hardening)                              | Build-less declarative TSX plugins (isolated Worker + `@kipivo/ui`), `ast-grep` gates, Bot orchestration evals              |

### Long-Term RFCs / Backlog (Unscheduled)

- [plans/backlog-rfcs.md](plans/backlog-rfcs.md): multi-Bot group chat (dedicated `group_messages` model), Bot Pages (requiring an isolated domain) & Guest Links, iOS Live Activities, remote PR/MR delivery (short-lived GitHub App tokens), and why cross-repo collaboration uses Subagents instead of adding a `project_repos` join table.

---

## 3. Archived Milestone History (`plans/archive/` · `M0 – M25`)

> All phases below are accepted and merged into `main`, archived under `plans/archive/` for historical context and decision traceability. Active plans (`release-beta.md`, `backlog-rfcs.md`) stay at the root of `plans/`. Always defer to the codebase and [ARCHITECTURE.md](ARCHITECTURE.md) for current implementation details.

### Phase 1: Proof-of-Work Core Loop (`M0 – M5`)

- [M0: Repository Foundation, Toolchain, CI, and Specs](plans/archive/m0-foundation.md)
- [M1: Shared Contracts (`packages/protocol`) and Control Plane Core (`apps/api`)](plans/archive/m1-api-protocol.md)
- [M2: Rust Local Runner (`kipivod`) and CLI](plans/archive/m2-rust-runner.md)
- [M3: Shared Frontend SDK, i18n, UI, and Workbench Blocks](plans/archive/m3-frontend-shared.md)
- [M4: `apps/web`, Golden E2E Suite, and `apps/desktop`](plans/archive/m4-web-desktop-e2e.md)
- [M5: `apps/mobile` (Expo) and Push Notifications](plans/archive/m5-mobile-push.md)

### Phase 2: Persistent AI Teammates, Cloud Sandbox, Compliance & Production Readiness (`M6 – M16`)

- [M6: ACP Multi-Agent Protocol, Streaming Timeline, Diff Review Upgrade, and Control-Plane Cleanup](plans/archive/m6-acp-streaming-diff.md)
- [M7: Continuous Bot Conversations, Pi `BotRuntime`, and Non-Blocking Approvals](plans/archive/m7-bots-approvals.md)
- [M8: Scheduled Routines, Space-Scoped Memory, and Deferred IM Channels](plans/archive/m8-routines-memory-im.md)
- [M9: Cloud Persistent Sandbox Computer and Human Browser Takeover](plans/archive/m9-sandbox-computer.md)
- [M10: Migrate `packages/i18n` to `@inlang/paraglide-js`](plans/archive/m10-i18n-paraglide.md)
- [M11: File Attachments, Large Artifact Object Storage, and Secure Runner Downloads](plans/archive/m11-files-storage.md)
- [M12: MCP, External Connectors, and Skills Ecosystem](plans/archive/m12-mcp-connectors-skills.md)
- [M13: BYOK Model Credentials, Settings Center, and Cost/Loop Circuit Breakers](plans/archive/m13-byok-settings-limits.md)
- [M14: Design System (`DESIGN.md`), UI Visual Polish, and Production Distribution](plans/archive/m14-design-system-release.md)
- [M15: Experience Polish and High-Leverage Extensions (Markdown, Split Diff, Skill Import, Mobile Fluidity, CLI Distribution)](plans/archive/m15-polish-extensions.md)
- [M16: Public Abuse Hardening, Self-Service Account Management, Legal Pages, and Web SSR SEO](plans/archive/m16-account-security-compliance.md)

### Wave 1: Console Naming, Three-Client Layout, and Beta Diagnostics (`M16A – M16C`)

- [M16A: Repository-Wide `workbench` → `console` Rename and `/console` Routes](plans/archive/m16a-console-rename.md)
- [M16B: Three-Client Console Layout and Information Architecture Redesign](plans/archive/m16b-layout-redesign.md)
- [M16C: Local `kipivod` Rolling Logs and `kipivo doctor / logs` Diagnostics](plans/archive/m16c-runner-diagnostics.md)

### Wave 2: Flexible Local Delivery, Inline Review, In-Run Interaction, and Terminal Hooks (`M17A – M17E`)

- [M17A: Flexible Local Delivery (`completed` / `keep_branch`), Isolated Checkpoint Restore, and Timeline Polish](plans/archive/m17a-checkpoints-branch-delivery.md)
- [M17B: Non-Blocking Subagents, Inline Diff Review Comments, and One-Click AI Conflict Resolution](plans/archive/m17b-subagents-review-loop.md)
- [M17C: Raw Terminal Logs, Stage Timings, Visual Preview Diffs, and Pre-Review Loop](plans/archive/m17c-raw-logs-timings-preview.md)
- [M17D: Three-Tier Dispatch Flows, In-Run Interaction Cards (with Rejection Notes), and Live `Steer / Queue`](plans/archive/m17d-interactive-runs-steer-flows.md)
- [M17E: Terminal Agent Hooks (`Away` Mode), Lock-Screen Quick Approvals, and Multi-Account Profile Discovery](plans/archive/m17e-terminal-hooks-away-mode.md)

### Wave 3: Open Automation, Mobile Experience, and Daily Productivity (`M18 – M20`)

- [M18: Event-Driven Webhooks and Reverse MCP Server (OAuth 2.1)](plans/archive/m18-webhooks-mcp-server.md)
- [M19A: Mobile Voice Dispatch and Workspace Files Library (`/files`)](plans/archive/m19a-voice-files-library.md)
- [M19B: Multi-IM Channel Registry and Slack / Discord / Feishu Integration](plans/archive/m19b-im-channels-matrix.md)
- [M20: Daily Productivity Closure (Full-Text Search, Inbox, Bot Templates, Advanced Routines, Snippets, Export)](plans/archive/m20-productivity-search-inbox.md)

### Wave 4: Team Workspaces, Enterprise Auth, Billing, and Observability (`M21A – M23`)

- [M21A: Multi-User Team Workspaces and Full-Stack RBAC (`owner / maintainer / member`)](plans/archive/m21a-team-workspaces-rbac.md)
- [M21B: Enterprise Auth (Passkey / 2FA / Turnstile), Sensitive-Path & `auto` Smart Approvals, and Prometheus `/metrics`](plans/archive/m21b-enterprise-auth-smart-approvals.md)
- [M22: Elastic Cloud Fly Sandbox Adapter and Stripe / Credits Billing](plans/archive/m22-cloud-sandbox-billing.md)
- [M23: User Usage Dashboard & Alerts, Gated `/ops` Console, and `evlog` / PostHog / SLO Observability](plans/archive/m23-ops-console-observability.md)

### Wave 5: Native Client Highlights, Label Routing, and Ecosystem (`M24`)

- [M24: Desktop Floating Composer & Prompt Links (8 KiB Short Links), Mobile Progress/Share/Offline Cache, Runner Label Routing, and Two-Way Issue Sync](plans/archive/m24-native-highlights-heterogeneous-runners.md)

### Wave 6: Release-Grade UI/UX Overhaul (`M25`)

- [M25: Airy Precision Design System, Lightweight `motion`, Marketing/Docs/Auth Surface, Agent Inbox & Diff Review Polish, 6-Section Settings, Shared `<Select>`, and Mobile Alignment](plans/archive/m25-release-ui-overhaul.md)

---

## 4. Deployment & Real-Device References

- Self-hosting & Desktop signed releases: [infra/selfhost/README.md](infra/selfhost/README.md)
- Railway production deployment: [infra/railway/README.md](infra/railway/README.md)
- Mobile device development & acceptance: [apps/mobile/README.md](apps/mobile/README.md)
