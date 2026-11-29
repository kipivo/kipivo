# M22：内部运维台、账号治理与全维度用量监控大盘

> 前置条件：M21 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与隐私红线**：
>
> - **运维权限严格由环境变量 `KIPIVO_OPS_ADMIN_EMAILS` 授予**：应用内绝不提供添加/提升运维管理员的接口，首个注册账号或 Workspace 所有者不自动拥有运维权限。
> - **最小数据可见性**：内部运维台**严禁查看用户的私有对话正文、私有 Memory、代码 Diff 内容或 BYOK/MCP 密钥明文**，仅允许查看元信息、健康状态与聚合用量。
> - 所有运维写操作必须填写操作原因并写入不可篡改的 `ops_audit_logs`。

## 1. 目标

补齐平台长期运营与用户自查所需的监控与治理能力：为用户侧提供清晰的用量趋势、多维拆解、CSV 导出与预算阈值告警；为平台运营者提供克制、强审计的 `/ops` 内部账号与用量监控台。

## 2. 交付清单

### 2.1 用户侧全维度用量监控与预算告警（`apps/api` + `packages/blocks` + `apps/mobile`）

- **用量聚合查询接口**（严格按 Workspace 权限隔离）：
  - 支持按日 / 周 / 月时间范围聚合；
  - 按 **Bot、模型、成员（团队空间）、资源类型（Input / Output / Cache Token、Sandbox 时长、存储）** 多维拆解；
  - 支持导出标准化 CSV 对账单（流式生成，防公式注入转义）。
- **预算阈值告警**：
  - 当账号或 Workspace 用量达到日/月预算或 Credits 余额的 **80%**（预警）与 **100%**（熔断）时，发送去重告警通知（站内通知 + Mobile Expo Push，每周期每阈值仅通知一次，避免告警轰炸）。
- **前端大盘**：
  - Web / Desktop `/workspaces/$workspaceId/settings`（或独立 `/usage` 视图）展示趋势图、明细表、套餐配额进度条与 CSV 导出按钮；
  - Mobile 同步查看今日/本月 Token、费用与配额使用率。

### 2.2 受控内部运维台（`/ops`，仅 `KIPIVO_OPS_ADMIN_EMAILS` 可见）

- **账号与 Workspace 治理（`/ops/accounts`）**：
  - 按邮箱 / User ID / Workspace ID 检索（仅返回基础元数据：状态、套餐、Credits 余额、在线 Runner 数、近期 Run 失败率、注册与最后活跃时间）；
  - 支持受控运维动作（均需填原因并落 `ops_audit_logs`）：
    - 冻结 / 解冻异常账号（冻结时立即撤销其全部会话与在线 Runner 连接）；
    - 人工发放或扣回限额 Credits（单次与月度硬上限保护）；
    - 强制终止失控的 Run 或暂停高频报错的 Routine。
- **平台级用量与健康监控（`/ops/overview`）**：
  - 全局聚合视图：日/月总 Token 吞吐、托管模型估算成本 vs Credits 消耗、各模型/Provider 失败率与 P95 延迟、在线本机与云端 Sandbox Runner 总数、429 限流热点与 Webhook 失败计数；
  - 审计日志检索页（`/ops/audit`）：按操作人、目标对象、时间范围查看 `ops_audit_logs`。

### 2.3 端到端日志（`evlog`）、监控上报（`PostHog`）与主动告警（`apps/api` + `apps/web` + `apps/desktop` + `apps/mobile` + `crates/runner`）

- **`evlog` Wide Events 结构化日志（`apps/api` + `apps/web` Nitro）**：
  - 使用 **`evlog`** 替换零散请求日志，按请求生命周期聚合一条完整上下文的 Wide Event（含 `request_id`、`trace_id`、`route`、`status`、`duration_ms`、`workspace_id`、`run_id`、`error_code`），贯穿客户端 → `apps/api` → `/ws/runner` → `crates/runner`；
  - 强制脱敏过滤器：严禁写入 Cookie、Authorization、BYOK/MCP 密钥、私有 Prompt、私有 Memory 与代码 Diff 正文；
  - 配置可选 `evlog` drain（支持 PostHog / OTLP）；未配置外部目标时默认仅输出 stdout JSON，自托管零外部依赖。
- **PostHog 异常上报与产品/运维遥测**：
  - 按环境变量（`POSTHOG_API_KEY`、`POSTHOG_HOST`）启用，未配置完全静默：
    - `apps/api`：通过 `evlog` drain 与 PostHog Node/HTTP 客户端上报脱敏 5xx 异常、关键生命周期事件（如 Run 完成/失败、Webhook 投递异常、熔断触发）；
    - `apps/web`、`apps/desktop`（含 Tauri Rust panic hook）、`apps/mobile`（RN 未捕获错误与原生崩溃）：上报脱敏异常栈、版本号、平台与关键交互指标，在设置页提供诊断上报开关。
- **本机 `kipivod` 滚动日志与诊断命令**：
  - `crates/runner` 写入本机滚动日志文件（`~/.kipivo/logs/daemon.log`，限制总大小与保留份数防占满磁盘）；
  - `crates/cli` 新增 `kipivo doctor` 与 `kipivo logs`，一键输出脱敏诊断摘要（版本、控制面连通性、WS 状态、Git/ACP 探测与近期错误），方便用户排障反馈。
- **主动 SLO 告警通知**：
  - 支持配置运维告警 Webhook（如 Telegram / Slack / 飞书 / Generic Webhook），在 5xx 错误率飙升、Postgres/Redis 探活异常、上游模型连续失败或推送大面积异常时按冷却窗口去重推送告警。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 非 `KIPIVO_OPS_ADMIN_EMAILS` 用户访问任意 `/ops` 接口一律返回 `403`；
   - 运维接口响应断言不包含私有消息正文、Diff 与密钥明文；
   - 冻结账号立即吊销会话并拒绝后续 RPC/WS 请求；
   - 运维发放 Credits 超单次上限被拒、所有写操作必落 `ops_audit_logs`；
   - 用量 80% / 100% 阈值告警去重触发（同一周期不重复轰炸）与 CSV 导出防公式注入测试；
   - `evlog` Wide Event 聚合与脱敏校验、PostHog drain 与告警 Webhook 在 mock HTTP 下正常触发与冷却去重，未配置时零外发请求。
2. `crates/runner` 与 `crates/cli` 单测覆盖：滚动日志大小上限控制、`kipivo doctor` 输出不含 `runner_token`。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
4. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 Android Metro 导出通过。
