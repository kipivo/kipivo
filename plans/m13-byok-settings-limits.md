# M13：BYOK 模型密钥管理、设置中心与费用/循环熔断

> 前置条件：M12 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全红线**：
>
> - 用户提交的 API Key 必须经服务端对称加密（如 AES-256-GCM，主密钥来自环境变量）落库，**API 绝不回传明文**（仅返回脱敏前缀/后四位）。
> - **硬性熔断底线高于一切审批模式**：费用预算超限与防死循环步数上限在 `ask` / `auto` / `never` 三种模式下均强制生效，不可绕过。
> - 普通用户账号与首个注册者永不自动获得服务器部署管理权限。

## 1. 目标

补齐完整的用户与 Workspace 设置中心，支持 BYOK（Bring Your Own Key）多模型接入、账号级默认配置与 Workspace 覆盖，以及防止 Agent 失控烧钱的硬性用量统计与熔断护栏。

## 2. 交付清单

### 2.1 数据模型与控制面逻辑（`packages/protocol` + `apps/api`）

- 新增业务表（应用层 UUIDv7，Drizzle `db:generate` 生成迁移）：
  - `provider_credentials`：`id, owner_id, provider, label, base_url?, encrypted_api_key, key_hint, created_at`
  - `user_preferences`：`user_id, default_model, default_thinking_level, default_approval_mode, daily_spend_limit_cents?, monthly_spend_limit_cents?, updated_at`
  - `workspace_overrides`：`workspace_id, default_model?, default_approval_mode?, daily_spend_limit_cents?`（仅作为显式例外覆盖账号默认）
  - `usage_ledger`：`id, workspace_id, user_id, bot_id?, run_id?, provider, model, input_tokens, output_tokens, estimated_cost_cents, created_at`
- 熔断器（`apps/api/src/agent/limits.ts`）：
  - 每次 `BotRuntime` 推理轮次前校验日/月累计费用是否超预算，超限立即终止并返回明确错误码（`spending_limit_reached`）；
  - 限制单次对话/Routine 的最大连续工具调用步数与重复相同工具调用检测，防死循环（`loop_limit_reached`），同步补齐 `@kipivo/i18n/errors` 错误文案。

### 2.2 设置中心界面（`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- Web / Desktop 设置中心：
  - 模型与密钥（BYOK）：添加/测试/删除模型 Provider 凭证，配置默认模型与思考深度；
  - 审批与安全：配置默认审批模式、查看和编辑 `allow / block` 列表、设置日/月费用上限；
  - 用量概览：按 Bot / 模型展示近期 token 与估算费用。
- Mobile：只读查看当前用量/预算状态，支持快速切换默认审批模式与接收预算告警推送。

## 3. 验收标准

1. `apps/api` 单测覆盖：密钥加密入库且 RPC 响应不含明文、账号默认 → Workspace 覆盖优先级、超预算强制熔断（含 `never` 模式）、死循环步数熔断与跨用户密钥隔离。
2. `packages/i18n` 单测覆盖新增错误码文案。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
