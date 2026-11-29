# M20：多人团队 Workspace / RBAC、企业级认证与 Prometheus 指标

> 前置条件：M19 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全红线**：
>
> - 权限校验统一收口在 `apps/api/src/access.ts`；绝不依赖前端隐藏按钮代替服务端鉴权。
> - `/metrics` 仅限内网或携带独立 `KIPIVO_METRICS_TOKEN` 访问，公网 Caddy（Railway & Self-host）明确返回 `404` 拦截。

## 1. 目标

将 Kipivo 从个人多 Workspace 升级为支持多人协作的团队工作空间，并补齐企业级安全认证（Passkey / 2FA / Turnstile）与标准运维指标暴露。

## 2. 交付清单

### 2.1 多人团队 Workspace 与 RBAC（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/web`）

- 新增 `workspace_members`（`workspace_id, user_id, role ('owner' | 'maintainer' | 'member'), joined_at`）与 `workspace_invitations`（`id, workspace_id, email, role, token_hash, expires_at, accepted_at`）。
- 升级 `apps/api/src/access.ts` 权限模型：
  - `owner`：管理成员、密钥、计费、删除空间；
  - `maintainer`：管理 Bot、Runner 绑定、MCP、审批高危变更；
  - `member`：对话、派活、查看自己/团队 Run，按策略审批非高危操作。
- 新增邀请接受页 `/invitations/$token` 与成员管理界面；用量统计支持按成员与 Bot 分维度查看。

### 2.2 企业级安全认证与人机校验（`apps/api` + `apps/web`）

- 基于 Better Auth 插件补齐：
  - **Passkey（WebAuthn）** 绑定与免密登录；
  - **2FA（TOTP）** 启用、恢复码与二次校验；
  - 可选 **Cloudflare Turnstile**（配置密钥时在公开注册/登录表单启用，未配置自动关闭）。

### 2.3 Prometheus `/metrics` 可观测性（`apps/api` + `infra/`）

- 在 `apps/api` 暴露 `GET /metrics`（校验 `KIPIVO_METRICS_TOKEN` Bearer 或仅内网监听）：导出 HTTP 请求延迟/状态码、在线 Runner 数、Run 状态分布、活跃 SSE 连接数、Webhook/推送失败计数。
- 在 `infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile` 拦截公网 `/metrics` 与 `/metrics/*` 返回 `404`。

## 3. 验收标准

1. `apps/api` 单测覆盖：三档角色权限矩阵（含越权操作被 `403` 拒绝）、邀请链接单次生效与过期、Passkey/2FA 验证流程、`/metrics` 鉴权与格式输出。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
