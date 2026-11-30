# M22：弹性云端 Sandbox、订阅套餐与精细化 Token / 资源计费引擎

> **执行顺序**：Wave 4 · 第 3 个（紧接 M21B 之后；仅在推进托管 SaaS 运营时必需）。
> **前置条件**：M21B 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`apps/api/src/sandbox/provider.ts` 与 `apps/api/src/db/schema/settings.ts`。
>
> **核心原则（开源自托管零锁定）**：
>
> - 计费、套餐配额与云端托管 Sandbox 适配器均通过环境变量按需启用；纯自托管部署（不配置 Stripe 与云 Sandbox 凭证）保持 100% 完整可用，零隐式外部依赖。
> - 严格区分 **BYOK 流量（仅统计用量，绝不扣减平台 Credits）** 与 **托管模型 / 云端 Sandbox 流量（实时原子预扣与结算 Credits）**。
> - 自动化测试禁止调用真实云 Sandbox API 或真实 Stripe API，一律基于 mock HTTP 端点。

## 1. 目标

在现有 `SandboxProvider` 与 M13 `usage_ledger` 底座上，接入生产级弹性云 Sandbox，并构建面向托管 SaaS 运营的订阅套餐、分项 Token/资源计价与 Stripe 计费闭环。

## 2. 交付清单（施工级明细）

### 2.1 云端弹性 Sandbox 适配器（`apps/api/src/sandbox/`）

- 在现有 `SandboxProvider` 接口（`apps/api/src/sandbox/provider.ts`）下，除本地 `docker` 适配器外新增生产云端适配器（如 **Fly Machines** 或 **E2B**）：
  - 支持按需冷启动、持久化卷挂载、空闲自动休眠挂起与崩溃重建；
  - 容器内继续运行标准 `kipivo daemon` 通过 `/ws/runner` 反连控制面，复用全部既有安全边界、审批流与浏览器人工接管机制。

### 2.2 订阅套餐与硬配额（`apps/api` + `packages/protocol`）

- 新增计费与配额表（应用层 UUIDv7，Drizzle `db:generate` 生成迁移）：
  - `billing_plans`（`free` / `pro` / `team`）：定义最大 Bot 数、最大并发 Run、每月包含 Credits、单文件上限、云 Sandbox 分钟配额、文件保留天数；
  - `subscriptions`：`id, workspace_id, plan_code, stripe_customer_id, stripe_subscription_id, status ('active' | 'past_due' | 'canceled' | 'trialing'), current_period_end`；
  - `credit_ledger`：不可变追加流水（充值、月度赠送、按量扣减、退款、运维赠送，余额通过事务行锁维护防并发超扣）；
  - `billing_events`：Stripe Webhook 事件幂等去重表（`stripe_event_id` 唯一键）。
- 月赠绑定对应订阅账期，账期结束即失效。Stripe 续订付款成功后按账期幂等发放新月赠。永久充值余额跨账期保留，套餐降级后仍可使用。
- 预扣和结算按 FEFO 消耗有效额度。先用当期月赠，再用限时赠送，最后用永久充值余额。限时赠送内部按到期时间排序。失败或结算释放时按原扣款分配退回各额度桶，已过期的额度仍然不可用。Stripe 退款只核减关联充值流水的额度。
- 在创建 Bot、派发 Run、启动云 Sandbox、上传文件等入口接入统一 `checkEntitlement()` 校验（未开启计费环境变量时 100% 放行）。

### 2.3 精细化 Token 与多维资源计价引擎（`apps/api/src/agent/` + `apps/api/src/billing/` + `packages/blocks`）

- **版本化价格表（`model_pricing`）**：按 `(provider, model, effective_from)` 记录分项单价，改价不影响历史已结算账单。
- **扩展 `usage_ledger` 与预扣结算逻辑**：
  - 在 `apps/api/src/db/schema/settings.ts` 的 `usage_ledger` 中扩展 `cache_read_tokens`、`cache_write_tokens`、`reasoning_tokens`、`billing_source ('byok' | 'hosted')`；
  - 新增资源计量项：云 Sandbox 运行秒数（`sandbox_seconds`）与对象存储占用字节（`storage_bytes`）；
  - 托管模式调用前原子预扣 Credits，失败无有效用量时立即释放，超过 15 分钟的孤儿预扣继续由现有维护周期回收。
- **Stripe 订阅与充值闭环**：
  - 支持 Stripe Checkout（订阅升级/降级、按量购买 Credits 加油包）、Customer Portal（账单与发票管理）、Webhook 签名校验与幂等入账、支付失败宽限期与自动降级保护；
  - Web / Desktop 设置页在启用计费时展示当前套餐、配额使用率、剩余 Credits、充值入口与账单门户链接（未启用时自动隐藏）。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 云端 `SandboxProvider` 生命周期（启动 / 挂起 / 恢复 / 销毁，mock HTTP）；
   - 分项 Token（含 cache read/write、reasoning）与 Sandbox 秒数精确微美分计价；
   - BYOK 模式绝不扣减 Credits、托管模式余额不足熔断、并发请求不出现负余额、调用失败释放预扣；
   - Stripe Webhook 验签、重复投递幂等与套餐配额拦截；
   - 未配置计费环境变量时自托管模式 100% 旁路不受阻。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
