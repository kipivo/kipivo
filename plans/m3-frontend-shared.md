# M3：前端共享 SDK、i18n、UI（含 Tokens）、工作台区块与 `apps/ladle`

> 此处保留 M3 当时的交付记录。独立组件实验室已移除，当前应用结构见 [ARCHITECTURE.md](../ARCHITECTURE.md)。

> 前置条件：M2 已完成且 `bun run check` 全绿。上游权威规范：[PLAN.md](../PLAN.md)、[AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：严守 5 个共享包边界（`protocol`、`client`、`i18n`、`ui`、`blocks`），不新增第 6 个包；`packages/client` 零 Node/Bun/DOM 依赖；`packages/ui` 与 `packages/blocks` 零 `if (isDesktop)` 硬编码；本阶段不做 `apps/web`、`apps/desktop`、`apps/mobile`。

## 1. 目标

构建三端复用的数据访问与实时失效层、多语言体系、Web 原子组件库（内聚 Tailwind v4 `@theme` Design Tokens）、核心 Proof-of-Work 工作台业务区块，以及与生产应用完全隔离的 `apps/ladle` 组件实验室。

## 2. 交付清单

### 2.1 `packages/client`

- 严格平台无关：只依赖宿主注入的 `fetch` 与鉴权配置，**禁止使用 `EventSource`、Node/Bun API 或 `window` / `document` 全局对象**（生命周期钩子如窗口回前台通过可选回调/适配器注入）。
- oRPC Client 封装（消费 `packages/protocol` 契约，类型全链路推导）。
- 基于注入 `fetch` 的 SSE 失效流客户端：
  - 解析 `text/event-stream`，支持携带 Cookie 或 Bearer `Authorization` 头。
  - 自动断线重连（退避）。
  - 收到 `run:<id>` 失效信号触发 `listEvents({ runId, afterSeq })` 增量追加；收到 `workspace:<id>` 信号失效对应 TanStack Query key；重连或回前台刷新活跃查询。
- TanStack Query Hooks：workspace、runners、projects、tasks、runs、events（增量追加）、approve / reject / cancel / retry mutations。
- 单元测试：覆盖 fetch 流 SSE 解析、断线重连、增量 `afterSeq` 追加逻辑。

### 2.2 `packages/i18n`

- Lingui 基础配置（默认只写源语言），建立英文（`en`）与中文（`zh`）目录骨架。
- 统一维护后端错误码（来自 `packages/protocol`）到多语言提示文案的完整映射（确保 `merge_conflict`、`checkout_dirty`、`not_on_default_branch`、`runner_lost` 等均有清晰可读文案）。
- 导出三端（Web / Desktop / Mobile）均可消费的 i18n helper。

### 2.3 `packages/ui`（纯 Web）

- Tailwind v4 配置，内聚语义化明暗 Design Tokens（`@theme` CSS 变量，不再单拆 `packages/tokens`）。
- 基于 Base UI + shadcn 风格实现核心原子组件（Button、Input、Textarea、Badge、Dialog、Tooltip、Tabs、ScrollArea、Select 等），统一 `size` 高度规范。
- 严格纯 UI 原子层，不含业务状态与平台判断。

### 2.4 `packages/blocks`

- 定义 `HostProvider` 接口与 React Context（注入平台能力：剪贴板、外链打开、通知、登录/退出触发、本地路径展示动作等），严禁 `if (isDesktop)` 硬编码。
- 消费 `packages/protocol` 中的 `runs` 状态转移表决定操作按钮的可用状态。
- 实现 3 个核心 Proof-of-Work 业务区块：
  1. `CommandBar`：选择项目 / 执行器 / 模型，快速输入 prompt 派活。
  2. `AgentTimeline`：结构化步骤时间线，展示 run 状态、增量事件流、执行耗时与错误码提示。
  3. `DiffReviewPane`：
     - Unified Diff 视图 + `.kipivo.toml` 自动检查结果徽章。
     - 一键批准（绑定 `head_sha`）与带反馈打回表单。
     - Diff 被截断（`truncated: true`）时展示醒目警告并强制二次确认（提交 `confirmTruncated: true`）。
     - 清晰展示合并失败原因（`merge_conflict`、`checkout_dirty`、`not_on_default_branch`）并允许处理后重试。

### 2.5 `apps/ladle`

- 独立 Ladle 调试台配置，只依赖 `packages/ui`、`packages/blocks`、`packages/i18n`、`packages/protocol`（Stories 数据取自 `packages/protocol` fixtures）。
- 覆盖核心区块全部关键状态：运行中、待审核、Diff 截断待二次确认、合并失败（冲突 / 工作区脏 / 非默认分支）、打回后的多轮 run、空态，并支持中英切换与明暗主题切换。

## 3. 验收标准

1. `apps/ladle` 可正常启动并构建，所有核心区块状态（含中英切换与明暗主题）均可预览。
2. `packages/client` 与 `packages/protocol` 静态检查确认无 Node/Bun/DOM 专属全局依赖。
3. `packages/ui` 与 `packages/blocks` 零平台硬编码。
4. `turbo run typecheck build` 与 `bun run check` 全绿。
