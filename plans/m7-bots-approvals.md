# M7：Bot 持续对话、后台 Run 卡片与非阻塞审批策略

> 前置条件：M6 已合入 `main` 且 `bun run check` 全绿。参考设计原则：持久队友（一条连续对话）、干活与审批均不阻塞聊天、审批策略可配置。

## 1. 目标

在完全保留现有 `runs` Proof-of-Work 闭环的前提下，将 Kipivo 的主交互模型从“一次性工单”升维为 **“常驻 Bot 队友（持续对话） + 后台 Run 执行单元 + 非阻塞审批卡片”**。

## 2. 交付清单

### 2.1 数据模型与契约（`packages/protocol` + `apps/api`）

- 新增业务表（应用层 UUIDv7，Drizzle `db:generate` 生成迁移）：
  - `bots`：`id, workspace_id, name, role_prompt, runtime_mode ('cloud_pi' | 'runner_executor'), preferred_runner_id?, default_project_id?, default_executor, default_model?, approval_mode ('ask' | 'auto' | 'never'), created_at`
  - `messages`：`id, bot_id, role ('user' | 'assistant' | 'system'), kind ('text' | 'run_card' | 'approval_card' | 'routine_report'), content, run_id?, approval_id?, created_at`
  - `approvals`：`id, workspace_id, bot_id, run_id?, kind ('merge_diff' | 'shell_command' | 'external_action' | 'human_takeover'), payload, status ('pending' | 'approved' | 'rejected' | 'expired'), expires_at?, decided_by?, decided_at?`
  - `approval_rules`：按 workspace 维护精确的 `allow` / `block` 规则列表（工具/命令/域名，支持从审批卡片一键加入）。
- `runs` 增加可选 `bot_id` 与 `message_id` 外键，兼容既有 Project → Task → Run 视图，同时让 Bot 可在后台派生多个互不阻塞的 `runs`。
- 审批模式逻辑：
  - `ask`：变更/外发/合并操作生成 `pending` 审批卡片并推 SSE + Expo Push；
  - `never`：仅受硬性 `block` 规则约束，其余直接放行；
  - `auto`：预留策略钩子（无配置评估模型时安全降级为 `ask`，绝不静默放行）。
  - 无人值守触发（如 M8 Routine/Webhook）的审批默认 30 分钟超时转 `expired` 并通知对话。

### 2.2 双模式 Bot 运行时（`apps/api/src/agent/`）

- 定义 provider-neutral 的 `BotRuntime` 接口，支持两种执行后端按 Bot 自由切换：
  1. **`cloud_pi`（云端大脑，基于 `pi-agent-core` + `pi-ai`）**：严禁将库或模型厂商名泄漏到控制面业务层与前端；适合 24/7 在线对话、Routines、IM 群聊与多步 Tool-Calling 循环（文字流式回复、读取上下文/附件、派生后台 `run` 给本机/云端 runner），支持中途插话（steering）、工具审批钩子及断流重试不重放已提交副作用。
  2. **`runner_executor`（远程调度桌面端本机 AI）**：经既有 `/ws/runner` 反连直接路由到在线的 `preferred_runner_id`（或同 workspace 可用在线 runner），复用电脑上已登录的本机订阅 Agent（Claude / Codex / OpenCode / ACP），**手机与 Web 无需额外配置云端 API Key 即可调用桌面端 AI 工作**；目标电脑离线时自动排队并在重连后接单。
- 自动化测试一律使用本地确定性 mock HTTP 模型端点与 `MockExecutor`（遵循 `AGENTS.md` 禁止调用真实模型红线）。

### 2.3 前端对话与非阻塞审批卡片（`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- Web / Desktop 新增 Bot 连续对话视图：
  - 左侧 Bot 列表 + Activity 视图切换（显示进行中与待审批项）；
  - 中间连续消息流：内嵌实时 `RunCard`（点击右侧滑出完整 `AgentTimeline` + `DiffReviewPane`）与 `ApprovalCard`（批准 / 拒绝 / 加入 Allow 列表）；
  - 存在未决 `ApprovalCard` 或后台运行中的 `Run` 时，底部输入框始终可用，永不阻塞继续对话。
- Mobile 同步支持 Bot 列表和新建 Bot、选择在线桌面 Runner 及本机可用执行器、对话消息流、点击推送直达审批卡片一键批准/打回。

## 3. 验收标准

1. `apps/api` 单测覆盖：Bot CRUD、消息发送与后台 Run 派生、三档审批模式与 `block` 规则优先级、审批超时 `expired`、跨空间越权拦截。
2. Playwright E2E 补充 1 条 Bot 对话主链路：发消息派生后台 Run → 对话未阻塞继续发第二条消息 → 出现审批卡片 → 一键批准完成合并。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
