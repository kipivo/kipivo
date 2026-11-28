# M6：ACP 多 Agent 协议、流式时间线、Diff 审核升级与控制面清债

> 前置条件：M0–M5（含 TanStack Start 与 shadcn Base Nova）已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：
>
> - 自动化测试严禁调用真实模型或真实 Agent CLI，一律使用 `MockExecutor` 与录制好的 ACP/事件 fixtures；真实 Agent 仅用于手动验收。
> - 修改任意 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json`，并确保 TS（Zod）与 Rust（serde）双向测试通过。
> - 遵守 [AGENTS.md](../AGENTS.md) 本机安全边界：`run.start` 禁止新增可执行字段，检查配置仍从 `base_sha` 读取 `.kipivo.toml`，环境变量走白名单。

## 1. 目标

把 Kipivo 从“Mock 跑通的 Proof-of-Work 骨架”打磨到 **“真实好用、多 Agent 通用、实时可见、低开销”**：

1. 在 `crates/runner` 引入 **ACP（Agent Client Protocol）** 执行器适配器与流式结构化事件上报，一举打通主流本机订阅 Agent，并让时间线在执行过程中持续实时更新；
2. 升级 `DiffReviewPane`（文件树侧栏、增删行统计、按文件跳转、代码语法高亮）并补齐 `Cmd+K` 全局命令面板与 Toast 反馈；
3. 清理前 5 个里程碑留下的两处控制面/守护进程技术债：新增 `run.cleanup` 消除 `daemon.rs` 8 秒空闲重连，以及消除 `runner-gateway.ts` 每秒全量 sweep。

## 2. 交付清单

### 2.1 协议与控制面清债（`packages/protocol` + `apps/api`）

- **新增 `run.cleanup` 消息（`S → R`）**：
  - 在 `packages/protocol/src/ws.ts` 新增 `{ type: "run.cleanup", run_id }`，同步更新 `packages/protocol/fixtures/ws-messages.json` 及 `crates/runner` 的 `serde` 类型与双向 fixture 测试。
  - 当 run 进入终态（`merged` / `rejected` / `failed` / `cancelled`）且对应 runner 在线时，服务端主动推送 `run.cleanup`；离线仍由重连时的 `welcome.cleanup_run_ids` 兜底。
- **修复 `apps/api/src/runner-gateway.ts` 每秒全量 sweep 技术债**（见 `AGENTS.md` 代码约束）：
  - 指令派发改为**按需定向唤醒**（`wake(runnerId?)`）：仅在 runner 上线、新建/打回/取消/批准 run、或某 run 进入终态释放槽位时触发对应 runner 的派发/补发，不再每秒全量扫所有连接。
  - 全局失联与派发超时维护任务改为**低频定时任务**（如 15s–30s，测试可通过配置调小），并用 Redis 分布式锁确保多实例部署时同一时间仅一个实例执行。
- **标准化流式事件负载 Schema**（`packages/protocol/src/run.ts`）：
  - 在兼容现有 `executor.started` / `executor.completed` / `check.started` / `check.completed` 基础上，规范流式步骤事件类型（如 `agent.message`、`agent.thought`、`tool.started`、`tool.completed`、`file.changed`），供 Web / Desktop / Mobile 统一渲染。

### 2.2 Rust Runner：ACP 适配器与流式事件（`crates/runner`）

- **流式 `AgentExecutor` 能力**：
  - 扩展 `AgentExecutor::run` 接收事件回调/通道，执行期间实时将结构化步骤事件写入本地 `Spool` 并触发 `Notify` 批量上报（沿用 100ms / 20 条批处理 + `ack` 续传）。
  - 同步升级 `MockExecutor`：执行期间产出多条逼真的流式步骤事件（如 `agent.message`、`tool.started`、`tool.completed`、`file.changed`），用于单测、冒烟脚本与 E2E 验证。
- **ACP（Agent Client Protocol）适配器**（仅放在 `crates/runner/src/executor/acp.rs`）：
  - 基于 stdio JSON-RPC 实现 ACP 客户端，支持探测并启动支持 ACP 的本机 Agent，将 ACP 流式通知实时映射为 Kipivo 结构化事件；保留超时杀进程组与环境变量白名单约束。
  - 编写基于录制 JSON-RPC 输出的确定性 Rust 单测（不调用真实模型）。
- **移除 `daemon.rs` 每 8 秒空闲重连**：
  - `crates/runner/src/daemon.rs` 接收服务端推送的 `run.cleanup` 后立即清理对应 worktree 与本地 run 记录，移除 `CLEANUP_INTERVAL = 8s` 的主动断线重连逻辑。

### 2.3 Diff 审核区升级与高频交互（`packages/ui` + `packages/blocks` + `apps/mobile`）

- **Diff 解析与渲染升级**：
  - 如需将纯 TS 的 Unified Diff 解析器（文件列表、每文件增删行统计、Hunk 拆分）同时供 Web 与 Mobile 复用，按三层准入原则可放进现有 `packages/protocol`（或新建纯平台无关包并在 `ARCHITECTURE.md` 记录理由）。
  - `DiffReviewPane`（Web/Desktop）升级：
    - 变更文件树侧栏（显示每文件 `+add / -del`、支持按文件点击跳转与折叠）；
    - 代码语法高亮（轻量客户端高亮方案，不影响首屏且保持大 Diff 分页/按需渲染性能）；
    - 保留 `headSha` 校验、截断二次确认弹窗与合并冲突/脏工作区重试入口。
- **基于 shadcn Base Nova 补齐高频交互**：
  - 在 `packages/ui` 按需添加 `Command`（或命令弹窗）与 `Toast` 组件（零 `@radix-ui/*`，基于 `@base-ui/react`）。
  - 在 `packages/blocks` 接入全局 `Cmd+K`（Windows/Linux `Ctrl+K`）命令面板（快速切项目、跳待审核 Run、快速派活），并在复制 SHA / 批准 / 打回 / 合并失败时给出清晰反馈。
  - `AgentTimeline` 升级支持流式事件卡片渲染（区分思考、工具调用、文件变更、检查结果，折叠长输出）。

## 3. 验收标准

1. `packages/protocol/fixtures/ws-messages.json` 包含 `run.cleanup` 与流式事件样例，TS（Zod）与 Rust（serde）双向测试全绿。
2. `apps/api` 单测覆盖：定向唤醒派发、`run.cleanup` 在线推送与离线 `welcome` 兜底、低频维护任务单实例锁。
3. `crates/runner` 单测覆盖：ACP 适配器基于录制流解析结构化事件、收到 `run.cleanup` 清理 worktree、无空闲 8 秒重连。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run scripts/smoke-runner.ts`、`bun run test:e2e`（Playwright 3 条黄金主链路）全部通过。
5. `apps/web` 与 `apps/desktop` 生产构建零 Story CSS 污染，Web 首页未引入 `blocks`/`client`。
