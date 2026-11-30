# M21B：企业级认证、敏感路径分级审批、智能 `auto` 评估器、外部密钥与 Prometheus 指标

> **执行顺序**：Wave 4 · 第 2 个（紧接 M21A 之后）。
> **前置条件**：M21A 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`apps/api/src/db/schema/approvals.ts` 与 `packages/protocol/src/bot.ts`。
>
> **安全与代码对齐红线**：
>
> - **不要重复建设已存在结构**：`packages/protocol/src/bot.ts` 已定义 `approvalMode: 'ask' | 'auto' | 'never'`（注意不是 `never_ask`），`apps/api/src/db/schema/approvals.ts` 已包含 `approval_rules`（精确 `allow` / `block`）与 `approvals.expiresAt`（30 分钟无人值守超时）。本里程碑只补齐 **`auto` 模式的审核模型评估器** 与 **敏感路径 glob 分级审批**。
> - **`block` 规则、费用熔断、循环熔断在任何审批模式下均不可绕过**；外站文本/Webhook/第三方输入必须显式标记为不可信数据，绝不视作用户指令。
> - `/metrics` 仅限内网或携带独立 `KIPIVO_METRICS_TOKEN` Bearer 访问；两份 `Caddyfile`（`infra/railway/Caddyfile` 与 `infra/selfhost/Caddyfile`）明确返回 `404` 拦截公网访问。
> - 外部 1Password Secret 适配器按环境变量启用，明文绝不落库、绝不进日志；未配置时 100% 保持现有本地 AES-256-GCM 模式。

## 1. 目标

补齐企业级安全认证（Passkey / 2FA / 可选 Turnstile）、细粒度敏感路径分级审批与 `auto` 智能评估器、可选外部 1Password 密钥源，以及标准 Prometheus `/metrics` 运维可观测性。

## 2. 交付清单（施工级明细）

### 2.1 企业级安全认证与人机校验（`apps/api` + `apps/web` + `packages/blocks`）

- **Better Auth 插件与 Schema 对齐（`apps/api/src/db/schema/auth.ts` + `db:generate`）**：
  - 接入 `passkey` 插件 → 补 `passkeys` 表；
  - 接入 `twoFactor` 插件 → `user` 表补 `two_factor_enabled` 列 + 补 `two_factors` 表（含加密恢复码）；
  - 可选 **Cloudflare Turnstile**（配置 `TURNSTILE_SECRET_KEY` + `VITE_TURNSTILE_SITE_KEY` 时在注册/登录表单校验 `cf-turnstile-response`，未配置自动关闭）。
- **多端认证与敏感操作边界明确**：
  - Desktop / Mobile 统一走 Web PKCE 登录页（`/desktop-sign-in`、`/mobile-sign-in`），天然在浏览器端完成 Passkey 与 2FA 验证；
  - CLI `kipivo login` Device Flow 在浏览器确认页复用同一已完成 2FA 的 Web 会话；
  - 开启 2FA 的账号执行 `account.delete` 或关闭 2FA 时，必须校验密码或有效 TOTP/恢复码。
- **前端**：Web / Desktop Settings 安全页支持绑定/删除 Passkey、开启/关闭 2FA（二维码 + 一次性展示恢复码）；Web 登录页支持 Passkey 一键登录与 2FA 验证码步骤。

### 2.2 敏感路径分级审批与智能 `auto` 评估器（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks`）

- **敏感路径分级审批（CODEOWNERS 风格）**：
  - 新增 `project_path_rules` 表（`id, project_id, glob_pattern, min_approver_role ('maintainer' | 'owner'), require_manual_ask: boolean, created_at`）；
  - Runner 在 `run.finished(ok)` 上报本次 Diff 涉及的文件路径列表 `changed_files?: string[]`（同步更新 `packages/protocol/src/ws.ts` 与 `fixtures/ws-messages.json`，旧 Runner 缺失该字段时由服务端从 Diff Artifact 解析兜底，**绝不信任客户端前端声明**）；
  - 控制面在 Run 进入 `awaiting_review` 及执行 `runs.approve` 时统一匹配 `project_path_rules`：命中敏感路径（如 `migrations/**`、`apps/api/src/auth/**`、`infra/**`）强制要求 `ask` 且校验批准人具备 `min_approver_role`（结合 M21A RBAC）。
- **补齐现有 `approvalMode = 'auto'` 的审核评估器（`apps/api/src/bots/auto-approver.ts`）**：
  - 在既有 `approval_rules`（`block` 最优先，其次 `allow`）未命中且 `approvalMode === 'auto'` 时，调用轻量评估器判断该工具调用/外站访问是否符合用户原意（外站响应/Webhook 内容严格包裹在不可信数据分隔块内）；
  - 评估器返回 `allow` 时自动放行并记录审计原因，返回 `ask`、超预算或评估调用失败时一律安全降级为普通待审批卡片。
  - 在审批卡片上强化「批准并加入始终允许」/「拒绝并加入始终拦截」快捷沉淀到既有 `approval_rules`。

### 2.3 可选外部 Secret Provider（`apps/api/src/secrets/`）

- 抽离统一 `SecretProvider` 接口：
  - 默认实现：`local_encrypted`（继续使用现有 `KIPIVO_CREDENTIALS_SECRET` AES-256-GCM 落库）；
  - 可选实现：`onepassword`（仅在配置 `OP_SERVICE_ACCOUNT_TOKEN` 或 `OP_CONNECT_HOST` 时启用），允许 BYOK 凭证保存 `op://vault/item/field` 引用而非密文，推理时按需拉取且短时内存缓存，**明文绝不落库、不进日志、不回传前端**。

### 2.4 Prometheus `/metrics` 可观测性（`apps/api` + `infra/`）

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
   - 1Password `SecretProvider` mock 拉取且断言明文不入库、不进日志；
   - `/metrics` 未配置/缺凭证返回 `404/401`，带合法 token 返回标准 Prometheus 文本指标。
3. 两份 `Caddyfile` 拦截 `/metrics` 校验通过。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
