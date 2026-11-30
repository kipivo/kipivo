# M21B：企业级认证、敏感路径分级审批、智能 `auto` 评估器与 Prometheus 指标

> **执行顺序**：Wave 4 · 第 2 个（紧接 M21A 之后）。
> **前置条件**：M21A 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`apps/api/src/db/schema/approvals.ts` 与 `packages/protocol/src/bot.ts`。
>
> **安全与代码对齐红线**：
>
> - **不要重复建设已存在结构**：`packages/protocol/src/bot.ts` 已定义 `approvalMode: 'ask' | 'auto' | 'never'`（注意不是 `never_ask`），`apps/api/src/db/schema/approvals.ts` 已包含 `approval_rules`（精确 `allow` / `block`）与 `approvals.expiresAt`（30 分钟无人值守超时）。本里程碑只补齐 **`auto` 模式的审核模型评估器** 与 **敏感路径 glob 分级审批**。
> - **`block` 规则、费用熔断、循环熔断在任何审批模式下均不可绕过**；外站文本/Webhook/第三方输入必须显式标记为不可信数据，绝不视作用户指令。
> - `/metrics` 仅限内网或携带独立 `KIPIVO_METRICS_TOKEN` Bearer 访问；两份 `Caddyfile`（`infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile`）明确返回 `404` 拦截公网访问。
> - 凭证继续使用现有本地 AES-256-GCM 加密和主密钥轮换机制。

## 1. 目标

补齐企业级安全认证（Passkey / 2FA / 可选 Turnstile）、细粒度敏感路径分级审批与 `auto` 智能评估器，以及标准 Prometheus `/metrics` 运维可观测性。

## 2. 交付清单（施工级明细）

### 2.1 企业级安全认证与人机校验（`apps/api` + `apps/web` + `packages/blocks`）

- **Better Auth 插件与 Schema 对齐（`apps/api/src/db/schema/auth.ts` + `db:generate`）**：
  - 接入 `passkey` 插件 → 补 `passkeys` 表；
  - 接入 `twoFactor` 插件 → `user` 表补 `two_factor_enabled` 列 + 补 `two_factors` 表（含加密恢复码）；
  - 可选 **Cloudflare Turnstile**（配置 `TURNSTILE_SECRET_KEY` + `VITE_TURNSTILE_SITE_KEY` 时在注册/登录表单校验 `cf-turnstile-response`，未配置自动关闭）。
- **多端认证与敏感操作边界明确**：
  - 已启用 2FA 的账号使用邮箱密码或 GitHub OAuth 登录，必须先完成 Kipivo TOTP 验证或原子消费一枚恢复码，才能签发正式会话；
  - Passkey 登录强制 `userVerification: "required"`，服务端校验 WebAuthn 签名和 UV 标志。完成生物识别或设备 PIN 验证后直接签发正式会话；
  - Desktop / Mobile 的 Web PKCE 授权和 CLI `kipivo login` 的 Device Flow 确认都要求正式会话；
  - 已启用 2FA 的账号执行 `account.delete` 或关闭 2FA 时，必须验证当前密码和有效 TOTP 或一次性恢复码，或者完成新的 Passkey UV 验证。Passkey 重验证绑定当前账号、会话与具体操作，短时有效且只可消费一次。
- **前端**：Web / Desktop Settings 安全页支持绑定/删除 Passkey、开启/关闭 2FA（二维码 + 一次性展示恢复码）；Web 登录页支持 Passkey 一键登录与 2FA 验证码步骤。

### 2.2 敏感路径分级审批与智能 `auto` 评估器（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks`）

- **敏感路径分级审批（CODEOWNERS 风格）**：
  - 新增 `project_path_rules` 表（`id, project_id, glob_pattern, min_approver_role ('maintainer' | 'owner'), require_manual_ask: boolean, created_at`）；
  - Runner 在 `run.finished(ok)` 上报本次 Diff 涉及的文件路径列表 `changed_files?: string[]`（同步更新 `packages/protocol/src/ws.ts` 与 `fixtures/ws-messages.json`，以 `hello.capabilities.changed_files` 声明支持。旧 Runner 缺失字段时由服务端解析完整 Diff Artifact。存在路径规则而且变更范围无法判定时强制主流程等待所有者人工审批，**绝不信任客户端前端声明**）；
  - 控制面在 Run 进入 `awaiting_review` 及执行 `runs.approve` 时统一匹配 `project_path_rules`：命中敏感路径（如 `migrations/**`、`apps/api/src/auth/**`、`infra/**`）强制要求 `ask` 且校验批准人具备 `min_approver_role`（结合 M21A RBAC）。
- **补齐现有 `approvalMode = 'auto'` 的审核评估器（`apps/api/src/bots/auto-approver.ts`）**：
  - 在既有 `approval_rules`（`block` 最优先，其次 `allow`）未命中且 `approvalMode === 'auto'` 时，调用轻量评估器判断该工具调用/外站访问是否符合用户原意（外站响应/Webhook 内容严格包裹在不可信数据分隔块内）；
  - 评估器返回 `allow` 时自动放行并记录审计原因，返回 `ask`、超预算或评估调用失败时一律安全降级为普通待审批卡片。
  - 在审批卡片上强化「批准并加入始终允许」/「拒绝并加入始终拦截」快捷沉淀到既有 `approval_rules`。

### 2.3 Prometheus `/metrics` 可观测性（`apps/api` + `infra/`）

- 在 `apps/api/src/control-plane/metrics.ts` 暴露 `GET /metrics`（`Content-Type: text/plain; version=0.0.4`，校验 `Authorization: Bearer ${KIPIVO_METRICS_TOKEN}`，未配置 token 时返回 `404`）：
  - `kipivo_http_requests_total{route,status}`、`kipivo_http_request_duration_seconds`
  - `kipivo_runners_online{kind}`、`kipivo_runs_by_status{status}`、`kipivo_sse_connections_active`
  - `kipivo_push_failures_total`、`kipivo_webhook_deliveries_total{provider,status}`
- 在 `infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile` 增加 `@metrics path /metrics /metrics/*` → `respond 404`。

## 3. 验收标准

1. `packages/protocol/fixtures/ws-messages.json` 覆盖 `run.finished(ok).changed_files`，TS（Zod）+ Rust（serde）双向测试全绿。
2. `apps/api` 单测覆盖：
   - Passkey 注册/校验、2FA 开启/校验与恢复码消费、Turnstile mock 验签；
   - 敏感路径 glob 命中强制升级 `ask` 并拦截低角色批准、`auto` 评估器（mock 模型）放行/降级、硬 `block` 不可绕过；
   - `/metrics` 未配置/缺凭证返回 `404/401`，带合法 token 返回标准 Prometheus 文本指标。
3. 两份 `Caddyfile` 拦截 `/metrics` 校验通过。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
