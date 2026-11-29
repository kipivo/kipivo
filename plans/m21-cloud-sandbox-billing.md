# M21：弹性云端 Sandbox、订阅套餐与精细化 Token / 资源计费引擎

> 前置条件：M20 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **核心原则（开源自托管零锁定）**：
>
> - 计费、套餐配额与云端托管 Sandbox 适配器均通过环境变量按需启用；纯自托管部署（不配置 Stripe 与云 Sandbox 凭证）保持 100% 完整可用，零隐式外部依赖。
> - 严格区分 **BYOK 流量（仅统计用量，绝不扣减平台 Credits）** 与 **托管模型/云端 Sandbox 流量（实时预扣与结算 Credits）**。

## 1. 目标

在现有 `SandboxProvider` 与 M13 `usage_ledger` 底座上，接入生产级弹性云 Sandbox，并构建面向托管 SaaS 运营的完整订阅套餐、分项 Token/资源计价与 Stripe 计费闭环。

## 2. 交付清单

### 2.1 云端弹性 Sandbox 适配器（`apps/api/src/sandbox/`）

- 在现有 `SandboxProvider` 接口下，除本地 `docker` 适配器外新增生产云端适配器（如 **Fly Machines** 或 **E2B**）：
  - 支持按需冷启动、持久化卷挂载、空闲自动休眠挂起与崩溃重建；
  - 容器内继续运行标准 `kipivo daemon` 通过 `/ws/runner` 反连控制面，复用全部既有协议与安全边界；
  - 自动化测试全部基于 mock HTTP 端点，不调用真实云 API。

### 2.2 订阅套餐与硬配额（`apps/api` + `packages/protocol`）

- 新增计费与配额表（应用层 UUIDv7，Drizzle `db:generate` 生成迁移）：
  - `plans` / 套餐配置（`free` / `pro` / `team`）：定义最大 Bot 数、最大并发 Run、每月包含 Credits、单文件上限、云 Sandbox 分钟配额、文件保留天数；
  - `subscriptions`：`id, workspace_id, plan_code, stripe_customer_id, stripe_subscription_id, status ('active' | 'past_due' | 'canceled' | 'trialing'), current_period_end`；
  - `credit_ledger`：不可变追加流水（充值、月度赠送、按量扣减、退款、运维赠送，余额由流水聚合或带版本锁账户表维护）；
  - `billing_events`：Stripe Webhook 事件幂等去重表。
- 在创建 Bot、派发 Run、启动云 Sandbox、上传文件等入口增加统一 `checkEntitlement()` 校验（自托管未开启计费时直接放行）。

### 2.3 精细化 Token 与多维资源计价引擎（`apps/api/src/agent/` + `apps/api/src/billing/`）

- **版本化价格表（`model_pricing`）**：按 `(provider, model, effective_from)` 记录分项单价，支持历史账单可追溯，改价不影响已结算记录。
- **扩展 `usage_ledger` 与 `spendingMeter`**：
  - 精确拆分 `input_tokens`、`output_tokens`、`cache_read_tokens`、`cache_write_tokens`、`reasoning_tokens` 及对应微美分成本；
  - 新增资源计量项：云 Sandbox 运行秒数（`sandbox_seconds`）与对象存储占用字节（`storage_bytes`）；
  - 托管模式调用前原子预扣 Credits，失败立即释放（延续既有防幽灵预扣机制），结算时按实际分项 Token 扣减。
- **Stripe 订阅与充值闭环**：
  - 支持 Stripe Checkout（订阅升级/降级、按量购买 Credits 加油包）、Customer Portal（账单与发票管理）、Webhook 验签与幂等入账、支付失败宽限期与自动降级保护。
- Web 设置页在启用计费时展示当前套餐、配额使用率、剩余 Credits、充值入口与账单门户链接。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 云端 `SandboxProvider` 生命周期（启动/挂起/恢复/销毁，mock HTTP）；
   - 分项 Token（含 cache read/write、reasoning）与 Sandbox 秒数精确计价；
   - BYOK 模式不扣 Credits、托管模式余额不足熔断、调用失败释放预扣；
   - Stripe Webhook 验签、重复投递幂等与套餐配额拦截；
   - 未配置计费环境变量时自托管模式 100% 旁路不受阻。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
