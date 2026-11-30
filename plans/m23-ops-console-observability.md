# M23：用户侧用量大盘、受控内部运维台 (`/ops`) 与 `evlog` / PostHog 可观测性

> **执行顺序**：Wave 4 · 第 4 个（紧接 M22 之后）。
> **前置条件**：M22 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> _(注：本机 `kipivod` 滚动日志与 `kipivo doctor / logs` 已在 M16C 提前落地，本里程碑不再重复建设。)_
>
> **安全与隐私红线**：
>
> - **运维权限严格由环境变量 `KIPIVO_OPS_ADMIN_EMAILS` 授予**：应用内绝不提供添加/提升运维管理员的接口，首个注册账号或 Workspace `owner` 不自动拥有运维权限。
> - **最小数据可见性**：内部运维台**严禁查看用户的私有对话正文、私有 Memory、代码 Diff 内容或 BYOK/MCP 密钥明文**，仅允许查看元信息、健康状态与聚合用量。
> - 所有运维写操作必须填写操作原因并写入不可篡改的 `ops_audit_logs`。
> - 所有外部遥测（PostHog / OTLP drain / SLO 告警 Webhook）均按环境变量按需启用；未配置时完全静默、零外发请求。

## 1. 目标

补齐平台长期运营与用户自查所需的全维度用量监控、预算告警、强审计 `/ops` 内部运维台，以及贯穿全栈的结构化日志（`evlog`）与可选异常遥测。

## 2. 交付清单（施工级明细）

### 2.1 用户侧全维度用量监控与预算告警（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`）

- **用量聚合查询接口**（严格按 M21A Workspace 权限隔离）：
  - 支持按日 / 周 / 月时间范围聚合；
  - 按 **Bot、模型、成员、资源类型（Input / Output / Cache / Reasoning Token、Sandbox 时长、存储）** 多维拆解；
  - 支持流式导出标准化 CSV 对账单（严格转义 `=`, `+`, `-`, `@` 开头字段防表格公式注入）。
- **预算阈值告警**：
  - 当账号或 Workspace 用量达到日/月预算或 Credits 余额的 **80%**（预警）与 **100%**（熔断）时，发送去重告警通知（写入 M20 站内通知中心 + Mobile Expo Push，每周期每阈值仅通知一次，防止告警轰炸）。
- **前端大盘**：
  - Web / Desktop Settings（或独立 `/usage` 视图）展示趋势图、明细表、套餐配额进度条与 CSV 导出按钮；
  - Mobile「我的」同步查看今日/本月 Token、费用与配额使用率。

### 2.2 受控内部运维台（`/ops`，仅 `KIPIVO_OPS_ADMIN_EMAILS` 可见）

- **Schema（`db:generate`）**：
  - 新增 `ops_audit_logs`：`id, actor_user_id, actor_email, action, target_kind, target_id, reason, metadata (jsonb), created_at`；
  - `user` 表新增 `frozen_at: timestamptz?`（冻结时立即吊销全部会话与在线 Runner 连接，后续 RPC/WS 请求一律返回 `403`）。
  - `runners.registered_by_user_id` 可空，外键指向 `user.id`，删除账号时置空。新注册的本机 Runner 一律记录注册人。
  - 冻结时吊销个人空间内全部 Runner、跨空间该账号登记的本机 Runner，以及该账号为 `owner` 或 `maintainer` 的团队空间内归属未知的历史本机 Runner（`kind = 'local'` 且 `registered_by_user_id IS NULL`）。已吊销设备同时断开，受影响的 `runnerIds` 记录在审计元数据。
  - 账号仅为 `member` 的团队空间不连带隔离历史本机 Runner。团队共享 Sandbox 不因此销毁。解冻后已吊销的 Runner Token 不自动恢复，由未冻结的 `owner` 或 `maintainer` 重新登记。
- **账号与 Workspace 治理（`/ops/accounts`）**：
  - 按邮箱 / User ID / Workspace ID 检索（仅返回基础元数据：状态、套餐、Credits 余额、在线 Runner 数、近期 Run 失败率、注册与最后活跃时间）；
  - 受控写动作（均必填原因并落 `ops_audit_logs`）：冻结/解冻账号、限额人工发放/扣回 Credits（带单次与月度硬上限保护）、强制终止失控 Run 或暂停高频报错 Routine。
- **平台级监控与审计（`/ops/overview`、`/ops/audit`）**：
  - 全局聚合视图：日/月总 Token 吞吐、托管成本 vs Credits 消耗、各模型/Provider 失败率与 P95 延迟、在线 `local`/`sandbox` Runner 总数、429 限流热点与 Webhook 失败计数；
  - 审计日志检索页按操作人、目标对象与时间范围查询 `ops_audit_logs`。

### 2.3 全栈结构化日志（`evlog`）、PostHog 异常上报与主动 SLO 告警（`apps/api` + `apps/web` + `apps/desktop` + `apps/mobile`）

- **`evlog` Wide Events 结构化日志（`apps/api` + `apps/web` Nitro）**：
  - 按请求生命周期聚合一条完整上下文的 Wide Event（含 `request_id`、`trace_id`、`route`、`status`、`duration_ms`、`workspace_id`、`run_id`、`error_code`），贯穿客户端 → `apps/api` → `/ws/runner`；
  - 强制脱敏过滤器：严禁写入 Cookie、Authorization、BYOK/MCP 密钥、私有 Prompt、私有 Memory 与代码 Diff 正文；
  - 支持可选 `evlog` drain（PostHog / OTLP）；未配置时默认仅输出 stdout JSON。
- **可选 PostHog 异常与遥测上报**：
  - 配置 `POSTHOG_API_KEY` + `POSTHOG_HOST` 时启用；未配置完全静默；
  - 覆盖 `apps/api` 脱敏 5xx 异常与关键生命周期事件，以及 `apps/web` / `apps/desktop`（含 Tauri Rust panic hook）/ `apps/mobile` 脱敏崩溃栈与版本信息；设置页提供诊断上报开关。
- **主动 SLO 告警通知**：
  - 支持配置运维告警 Webhook（Telegram / Slack / 飞书 / Generic），在 5xx 错误率飙升、Postgres/Redis 探活异常、上游模型连续失败或推送大面积异常时按冷却窗口去重推送告警。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 非 `KIPIVO_OPS_ADMIN_EMAILS` 用户访问任意 `/ops` 接口一律返回 `403`；
   - 运维接口响应断言不包含私有消息正文、Diff 与密钥明文；
   - 冻结账号立即吊销会话并拒绝后续 RPC/WS 请求；
   - 运维发放 Credits 超单次上限被拒、所有写操作必落 `ops_audit_logs`；
   - 用量 80% / 100% 阈值告警同周期去重、CSV 导出防公式注入测试；
   - `evlog` Wide Event 脱敏校验、PostHog drain 与告警 Webhook 在 mock HTTP 下正常触发与冷却去重，未配置时零外发请求。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
