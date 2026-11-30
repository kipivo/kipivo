# M18：事件驱动 Webhooks 与反向 MCP Server（OAuth 2.1）

> **执行顺序**：Wave 3 · 第 1 个（紧接 M17E 之后）。
> **前置条件**：M17E 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全红线**：
>
> - 所有入站 Webhook 必须使用恒定时间比较（`timingSafeEqual`）校验平台签名并校验防重放 delivery ID，验签失败一律返回 `401`。
> - Webhook 触发的无人值守 Run（`dispatch_source: 'webhook'`）仅接收明确标记的不可信外部上下文，排除用户私有设置、Memory 和对话历史。只有具备可验证隔离能力的 Runner 才能自动执行并在隔离 Worktree 内生成 Diff 与检查结果。合并和外部副作用须经人工审批，待决 30 分钟后转 `expired`。
> - 反向 MCP Server 必须通过 OAuth 2.1 显式授权（含 `/oauth/consent` 确认页），严格限制在授权 Workspace 与最小 scope 内，**合并/删除等破坏性操作不可由外部 MCP 直接放行**。
> - 修改 Drizzle Schema 后统一用 `bun --filter @kipivo/api db:generate` 生成迁移，不手写迁移快照。

## 1. 目标

让 Kipivo 从“人工主动派活”升级为“事件自动接活 + 双向开放平台”：既能响应 GitHub / Sentry 等外部事件自动排查并产出修复 Diff，也能作为标准 MCP Server 被外部 IDE 与 Agent 安全调用。

## 2. 交付清单（施工级明细）

### 2.1 入站事件驱动 Webhooks（`packages/protocol` + `apps/api` + `packages/blocks` + `infra/`）

- **Schema（`apps/api/src/db/schema/`，`db:generate` 生成迁移）**：
  - 扩展 `apps/api/src/db/schema/runs.ts` 的 `bot_dispatch_source` 枚举：由 `['user', 'external', 'routine']` 扩展为 `['user', 'external', 'routine', 'webhook']`；
  - 新增 `webhook_triggers`：`id, workspace_id, bot_id, provider ('github' | 'sentry' | 'generic'), encrypted_secret, secret_hint, event_filter (jsonb), prompt_template, enabled, created_at`（密钥复用现有 `KIPIVO_CREDENTIALS_SECRET` AES-256-GCM 加密封装）；
  - 新增 `webhook_deliveries`：`id, trigger_id, delivery_id, status ('accepted' | 'ignored' | 'failed'), run_id?, received_at`（`(trigger_id, delivery_id)` 唯一键防重放）。
- **入站端点（`apps/api/src/channels/webhooks.ts`）**：
  - `POST /webhooks/:triggerId`（同步在 `infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile` 将 `/webhooks/*` 加入 `@control` 转发给 `api`）：
    - `github`：校验 `X-Hub-Signature-256`，支持 Issue/PR 评论中 `@kipivo` 提及触发；
    - `sentry`：校验 `Sentry-Hook-Signature`，提取报错堆栈与 issue URL 组装排查 prompt；
    - `generic`：校验 `X-Kipivo-Signature-256`（HMAC-SHA256 覆盖 `deliveryId + "." + 原始请求体`）+ `X-Kipivo-Delivery`；
    - 校验通过后按 `prompt_template` 触发后台 Bot/Run（`dispatch_source: 'webhook'`），无人值守审批沿用现有 30 分钟超时机制；已登记隔离能力的首选 Runner 离线时，Run 进入 `queued` 并在重连后重新校验能力。可用执行器为通过实测隔离探针的 `codex-isolated`，不满足条件时拒绝派发。
- **管理界面**：Web / Desktop 的 Bot 设置页新增 Webhooks 标签（一键复制 URL、轮换签名密钥、查看最近 20 条投递记录）。

### 2.2 反向 MCP Server 与 OAuth 2.1 Provider（`apps/api` + `apps/web` + `infra/`）

- **Better Auth OAuth 2.1 表与插件（`apps/api/src/db/schema/auth.ts` + `db:generate`）**：
  - 采用与仓库版本兼容的官方 Better Auth OAuth 2.1 Provider 插件，使用 Authorization Code + S256 PKCE。以启用配置实际需要的官方 Schema 为准，使用 `db:generate` 生成迁移。
  - 在 `apps/api` 暴露发现端点：
    - `GET /.well-known/oauth-authorization-server`
    - `GET /.well-known/oauth-protected-resource`
    - 同步在两份 `Caddyfile` 的 `@control` 中加入 `/.well-known/*` 与 `/mcp`。
- **授权确认页（`apps/web/src/routes/(auth)/oauth-consent.tsx`）**：
  - 受登录保护，清晰展示第三方客户端名称、授权的 Workspace 与请求的 scope（`read:runs`、`write:dispatch`），用户点击允许/拒绝走 CSRF 保护的 POST 表单。
- **Streamable HTTP MCP 端点（`apps/api/src/mcp-server/`）**：
  - `POST /mcp`（校验 OAuth Bearer token、scope 与 Workspace 归属），暴露 4 个受控工具：
    1. `list_projects`（需 `read:runs`）
    2. `list_runs`（需 `read:runs`）
    3. `get_run_diff`（需 `read:runs`，返回截断保护后的摘要、检查结果与 Diff）
    4. `dispatch_task`（需 `write:dispatch`，仅创建 `queued` Run，**严禁提供 `approve` / `merge` / `delete` 工具**）。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - GitHub / Sentry / Generic 三种签名校验通过与篡改返回 `401`、重复 `delivery_id` 幂等忽略、无人值守 30 分钟审批超时转 `expired`；
   - OAuth 2.1 授权码换 token、`/mcp` 工具调用、缺 scope 返回 `403`、跨 Workspace 越权拦截。
2. `infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile` 同步转发 `/webhooks/*`、`/mcp`、`/.well-known/*` 且通过 `caddy validate`（或配置测试）。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
