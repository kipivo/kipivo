# M20：多人团队 Workspace / RBAC、企业级认证与 Prometheus 指标

> 前置条件：M19 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全红线**：
>
> - 所有权限校验必须统一收口在 `apps/api/src/access.ts`，绝不依赖前端隐藏按钮代替服务端鉴权。
> - `/metrics` 仅限内网或携带独立 `KIPIVO_METRICS_TOKEN` Bearer 访问，公网 Caddy（`infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile`）明确返回 `404` 拦截。
> - 修改 Drizzle schema 后统一用 `bun --filter @kipivo/api db:generate` 生成迁移，不手写迁移快照。

## 1. 目标

将 Kipivo 从个人多 Workspace 升级为支持多人协作的团队工作空间，补齐企业级安全认证（Passkey / 2FA / 可选 Turnstile）与标准 Prometheus 运维指标。

## 2. 交付清单（施工级明细）

### 2.1 多人团队 Workspace 与 RBAC（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/web`）

- **Schema（`apps/api/src/db/schema/` + `db:generate`）**：
  - `workspace_members`：`workspace_id, user_id, role ('owner' | 'maintainer' | 'member'), joined_at`（联合主键 `(workspace_id, user_id)`；迁移时自动为所有既有 `workspaces` 写入 `owner` 成员记录）。
  - `workspace_invitations`：`id, workspace_id, email, role ('maintainer' | 'member'), token_hash, invited_by, expires_at, accepted_at, created_at`（`token_hash` 唯一键，7 天过期，单次消费）。
- **权限矩阵（统一收口在 `apps/api/src/access.ts`）**：
  - `owner`：全部权限 + 成员增删/角色调整 + 计费/密钥管理 + 删除 Workspace；
  - `maintainer`：管理 Bot / Project / Runner / MCP / Skills / Webhooks + 审批高危变更与合并；
  - `member`：对话、派活、查看工作空间 Run 与 Diff，不能吊销 Runner、不能改空间级密钥或删除空间。
- **oRPC 与前端**：
  - 新增 `workspaces.listMembers`、`workspaces.inviteMember`、`workspaces.acceptInvitation`、`workspaces.updateMemberRole`、`workspaces.removeMember`；
  - Web 新增 `/invitations/$token` 接受邀请页（未登录先跳登录并回跳）及工作空间成员管理面板；用量统计支持按成员筛选。

### 2.2 企业级安全认证与人机校验（`apps/api` + `apps/web`）

- **Better Auth 插件与 Schema 对齐（`apps/api/src/db/schema/auth.ts` + `db:generate`）**：
  - 接入 `passkey` 插件 → 补 `passkeys` 表；
  - 接入 `twoFactor` 插件 → `users` 表补 `two_factor_enabled` 列 + 补 `two_factors` 表（含加密恢复码）；
  - 可选 **Cloudflare Turnstile**（配置 `TURNSTILE_SECRET_KEY` + `VITE_TURNSTILE_SITE_KEY` 时在注册/登录表单校验 `cf-turnstile-response`，未配置自动关闭）。
- **前端**：Settings 安全页支持绑定/删除 Passkey、开启/关闭 2FA（二维码 + 恢复码一次性展示）；登录页自动支持 Passkey 一键登录与 2FA 验证码步骤。

### 2.3 Prometheus `/metrics` 可观测性（`apps/api` + `infra/`）

- 在 `apps/api/src/control-plane/metrics.ts` 暴露 `GET /metrics`（`Content-Type: text/plain; version=0.0.4`，校验 `Authorization: Bearer ${KIPIVO_METRICS_TOKEN}`，未配置 token 时返回 `404`）：
  - `kipivo_http_requests_total{route,status}`、`kipivo_http_request_duration_seconds`
  - `kipivo_runners_online{kind}`、`kipivo_runs_by_status{status}`、`kipivo_sse_connections_active`
  - `kipivo_push_failures_total`、`kipivo_webhook_deliveries_total{provider,status}`
- 在 `infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile` 增加 `@metrics path /metrics /metrics/*` → `respond 404`。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - `owner / maintainer / member` 三档角色权限矩阵穷举（含 `member` 尝试吊销 Runner / 删空间返回 `403`、不能移除最后一个 `owner`）；
   - 邀请链接单次接受、过期拒收、邮箱不匹配拒收；
   - Passkey 注册/校验、2FA 开启/校验与恢复码消费、Turnstile mock 验签；
   - `/metrics` 缺凭证返回 `401/404`、带正确 token 返回合法 Prometheus 指标。
2. 两份 `Caddyfile` 拦截 `/metrics` 通过 `caddy validate`。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
