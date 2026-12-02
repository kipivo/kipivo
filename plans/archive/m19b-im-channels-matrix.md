# M19B: Multi-IM Channel Architecture Refactor & Slack / Discord / Feishu Integration

> **Execution Order**: Wave 3 · #3 (immediately after M19A).
> **Prerequisites**: M19A is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), and `apps/api/src/channels/index.ts` before starting.
>
> **Security & Scope Guardrails**:
>
> - Keep all IM channel adapters cohesive inside `apps/api/src/channels/` without creating new packages; reuse unified `messages`, `approvals`, and `channel_outbox` delivery pipelines.
> - All channel signature verification must strictly follow each platform's official specification using constant-time comparison; failed verification must always return `401`.
> - External members in group chats/channels may ask questions or message the Bot, but approval card buttons and high-risk merge actions **may only take effect when clicked by a bound authorized operator (Workspace owner / later M21A members with approval permissions)**; clicks from anyone else must be rejected with an unauthorized notice.
> - Preserve existing Telegram identity verification. Slack, Discord, and Feishu open external-member entry only for explicit Bot mentions or ask commands in group channels. For `cloud_pi`, use only the current question—never load primary session history, Memory, Skills, or tools—and reply only to the originating channel. For `runner_executor`, tag the question as untrusted and forward it to the Workspace owner for manual dispatch; receipts reply only to the originating channel. Truncated Diffs must always be approved inside Kipivo's full detail view.
> - All new IM channels are enabled on demand via environment variables; when corresponding secrets are absent, they remain disabled with zero implicit external dependencies.

## 1. Goals

Refactor `apps/api/src/channels/` from a hardcoded Telegram singleton into a true multi-platform `ChannelAdapter` registry, then integrate three major team IM platforms—Slack, Discord, and Feishu—over the unified protocol.

## 2. Deliverables (Implementation Details)

### 2.1 Schema & Channel Gateway Registry Refactor (`packages/protocol` + `apps/api/src/channels/`)

- **Schema alignment (`packages/protocol/src/bot-settings.ts` + `apps/api/src/db/schema/channels.ts` + `db:generate`)**:
  - Extend the existing `channel_provider` enum (column name `channel_bindings.provider`, not `platform`) from `['telegram']` to `['telegram', 'slack', 'discord', 'feishu']`;
  - Add a `provider` column to `channel_link_challenges` (default `'telegram'` for backward compatibility) so temporary link codes bind to their target platform;
  - Extend `channels.createLink` with optional `provider` (default `'telegram'`), and expose enabled IM platforms via `channels.providers` (or attached to `list`).
- **Extract platform-agnostic interfaces (`apps/api/src/channels/adapter.ts`)**:
  - Lift `ChannelAdapter`, `ChannelMessage`, and `ChannelCallback` currently defined in `telegram.ts` into a standalone interface file;
  - Refactor `createChannelGateway` in `apps/api/src/channels/index.ts` to accept a provider-indexed adapter map `Record<ChannelProvider, ChannelAdapter | undefined>`;
  - Refactor `apps/api/src/channels/outbox.ts` to dispatch messages/approval cards by `channel_bindings.provider` without cross-platform interference;
  - Mount unified `POST /channels/:provider/webhook` in `apps/api/src/control-plane/http.ts` (keeping `/channels/telegram/webhook` fully compatible and matching existing Caddy `/channels/*` rules automatically).

### 2.2 Three New Platform Adapters (`apps/api/src/channels/`)

- **`slack.ts` (Slack Events API + Interactivity)**:
  - Verify `X-Slack-Signature` (HMAC-SHA256) + `X-Slack-Request-Timestamp` (5-minute replay window);
  - Handle `url_verification` challenges, channel/DM messages, and `/kipivo_link <code>` linking;
  - Render approval cards with Block Kit and handle Approve / Reject button callbacks.
- **`discord.ts` (Discord Interactions Endpoint)**:
  - Verify Ed25519 signatures (`X-Signature-Ed25519` + `X-Signature-Timestamp`) via Web Crypto / Node `crypto`;
  - Handle `PING` (Type 1) handshakes, Slash command/message dispatch, and Message Component button approval callbacks.
- **`feishu.ts` (Feishu Event Subscriptions + Interactive Card Callbacks)**:
  - Verify Feishu Challenge, signature, and Verification Token;
  - Handle message event linking and dispatch as well as interactive card button approval callbacks.

Platform configurations uniformly point their events, commands, and interactive callbacks to `/channels/<provider>/webhook`. Slack configures `/kipivo_link`, `/kipivo_ask`, `app_mention`, and Bot-visible message events. Discord registers `/kipivo_link` with required string option `code` and `/kipivo_ask` with required string option `question`. Feishu custom apps subscribe to `im.message.receive_v1` and the newer `card.action.trigger`, enable Encrypt Key, link in-channel via `/kipivo_link <code>`, and accept external questions via `/kipivo_ask <question>`.

### 2.3 Management UI & Internationalization (`packages/blocks` + `packages/i18n`)

- Update Web / Desktop Bot Settings (Channels panel) to select among enabled platforms and display Telegram / Slack / Discord / Feishu link codes, bound channel lists, and unlink actions;
- Add corresponding entries to `packages/i18n/messages/en.json` and `zh.json`.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - Existing Telegram linking, dispatch, and approval regression tests remain green;
   - Slack (valid signature / tampered / expired timestamp `401`), Discord (valid Ed25519 / tampered `401` + `PING`), and Feishu (Challenge / signature verification `401`);
   - Duplicate `update_id` idempotency across all three platforms, link code redemption, rejecting approval button clicks from unauthorized users, and blocking direct approval of truncated Diffs with a prompt to review in Kipivo;
   - Multi-platform mixed delivery in `channel_outbox` without cross-platform blocking;
   - External group members only trigger on explicit asks; verify Cloud Q&A context/tool isolation and channel-only replies, and verify Runner Bots only forward requests without auto-dispatching.
2. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are completely green.
