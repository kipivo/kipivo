# M18：事件驱动 Webhooks 与反向 MCP Server（OAuth 2.1）

> 前置条件：M17 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全红线**：
>
> - 所有入站 Webhook 必须校验签名（HMAC-SHA256 / 平台签名头）与防重放，验签失败直接返回 `401`。
> - Webhook 触发的无人值守 Run 不可访问用户私有设置或越权操作，涉及变更/合并/外发的高危动作强制发出非阻塞审批卡片并在 30 分钟无响应后自动过期。
> - 反向 MCP Server 必须通过 OAuth 2.1 显式授权（含用户确认页），严格限制在授权的 Workspace 范围与最小权限 scope 内。

## 1. 目标

让 Kipivo 从“人工主动派活”升级为“事件自动接活 + 双向开放平台”：既能响应 GitHub / Sentry 等外部事件自动排查修复，也能作为标准 MCP Server 被外部 IDE 与 Agent 安全调用。

## 2. 交付清单

### 2.1 入站事件驱动 Webhooks（`packages/protocol` + `apps/api` + `packages/blocks`）

- 新增 `webhook_triggers` 表（`id, workspace_id, bot_id, provider ('github' | 'sentry' | 'generic'), encrypted_secret, event_filter, prompt_template, enabled, created_at`）。
- 提供统一入站端点 `/webhooks/:triggerId`：
  - 校验平台签名与去重 delivery ID；
  - 支持 GitHub Issue/PR `@kipivo` 评论触发、Sentry 报错告警触发与通用 JSON Webhook 触发；
  - 触发后以 `dispatch_source: 'webhook'` 启动后台 Bot/Run，产出修复 Diff 与审批卡片并推送手机。
- Web / Desktop 的 Bot 设置页新增 Webhooks 管理界面（一键复制 Webhook URL、轮换签名密钥、查看近期触发日志）。

### 2.2 反向 MCP Server 与 OAuth 2.1 Provider（`apps/api` + `apps/web`）

- 在 `apps/api` 暴露标准 Streamable HTTP `/mcp` 端点及 `.well-known/oauth-authorization-server`、`.well-known/oauth-protected-resource` 发现端点。
- 在 `apps/web` 新增 `/oauth/consent` 授权确认页（受登录保护、明示请求的 Workspace 与只读/派活 scope）。
- 暴露受控 MCP 工具集：`list_projects`、`list_runs`、`get_run_diff`、`dispatch_task`（只允许派活与读取证据，**合并/删除等破坏性操作仍需人在 Kipivo 内审批**）。

## 3. 验收标准

1. `apps/api` 单测覆盖：GitHub/Sentry/Generic Webhook 验签通过与篡改拒签、delivery 去重、无人值守 30 分钟审批超时；OAuth 2.1 授权流与 `/mcp` 工具权限/跨空间越权拦截。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
