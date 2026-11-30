# M17B：非阻塞多 Subagent、Diff 行级批注打回与 AI 一键解冲突

> **执行顺序**：Wave 2 · 第 2 个（紧接 M17A 之后）。
> **前置条件**：M17A 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与协议红线**：
>
> - 本机安全边界不变：`run.start` 与 `run.merge` 绝不携带命令、环境变量或路径；合并策略仅限协议枚举 `squash | rebase | merge`。
> - 修改 `run.merge` 协议字段前先更新 [ARCHITECTURE.md](../ARCHITECTURE.md)，同步更新 `packages/protocol/fixtures/ws-messages.json` 并通过 TS（Zod）+ Rust（serde）双向测试。
> - Subagent 严格继承父 Bot 的 Workspace 权限、预算上限与审批策略，绝不因派生子任务而绕过审批或扩大访问边界。
> - AI 一键解冲突生成的子 Run 完成后必须回到 `awaiting_review` 等待人工审批，**绝不自动合并**。

## 1. 目标

将 Kipivo 最具差异化的「**派发 → 精细审查 → 打回迭代 → 安全合入**」Proof-of-Work 闭环做到极致：支持主 Bot 并行派生多 Subagent（兼作多仓协同的自然解法）、支持在 Diff 任意行区间写批注打包打回、支持 `squash / rebase / merge` 策略与冲突后一键 AI 调解。

## 2. 交付清单（施工级明细）

### 2.1 非阻塞多 Subagent 协作与跨 Agent 单轮覆盖（`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`）

- **Schema（`apps/api/src/db/schema/runs.ts`，`db:generate` 生成迁移）**：
  - `runs` 新增可选 `parentMessageId: uuid`（指向触发派生的父 Bot 对话消息/轮次）、`subagentLabel: text`。
- **`BotRuntime` 工具扩展（`apps/api/src/agent/`）**：
  - 新增 `spawn_subagent({ title, prompt, projectId?, executor?, model?, label? })`：
    - 校验 `projectId` 属于同一 Workspace、校验当前 Bot 审批策略与预算熔断；
    - 异步创建并派发子 Task/Run，立即返回 `runId` 给父对话，**绝不阻塞用户继续发消息**（并支持并行派生多个不同项目的子 Run，满足跨仓库协作需求而不破坏 `1 Run = 1 Repo` 不变量）；
    - 子 Run 进入终态后，控制面校验父 Bot 对话是否被用户新指令取代或主动取消（通过 turn/message 版本或状态校验），未过期则将结果摘要作为结构化卡片回调注入父对话。
- **跨 Agent 单轮接力**：
  - `messages.send` 增加可选 `executor`、`model` 单轮覆盖字段（校验长度与合法性）；
  - `AgentTimeline` 与消息/Run 卡片清晰展示本轮实际使用的 `executor` / `model` 及 `subagentLabel`。

### 2.2 Diff 行级批注打回（Inline Comments）（`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`）

- **Schema（`apps/api/src/db/schema/runs.ts` + `db:generate`）**：
  - 新增 `run_review_comments` 表：`id (uuidv7), run_id, author_user_id, file_path, line_start, line_end, side ('old' | 'new'), body, created_at`（加 `run_id` 索引与 `line_start > 0 and line_end >= line_start` CHECK 约束）。
- **oRPC 扩展（`packages/protocol/src/rpc.ts`）**：
  - `runs.reject` 增加可选 `inlineComments: z.array(reviewCommentInput).max(50).optional()`；
  - 新增 `runs.listReviewComments({ runId })` 供历史 Run 审核记录回看。
- **事务逻辑（`apps/api/src/runs.ts`）**：
  - 用户打回时，在同一事务内写入 `run_review_comments`、将当前 Run 经 `transitionRun(awaiting_review → rejected)` 更新，并将整体 `feedback` 与结构化 `file_path:line_start-line_end (side)` 批注列表规范化拼装为子 Run 的 `feedback` 字段（复用现有 `run.start.feedback` 通道，不破坏 WS 协议安全边界）。
- **UI**：
  - `packages/blocks/src/review/`（Unified 与 Split 双视图均支持）点击行号或选择行区间添加批注草稿、展示草稿列表与编辑/删除，统一点击「打回修改」提交；
  - `apps/mobile` Run Diff 页面支持按文件快速附带行号区间批注并打回。

### 2.3 多合并策略与合并冲突一键 AI 调解（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks` + `apps/mobile`）

- **Schema 与协议**：
  - `projects` 新增 `merge_strategy`（enum `'squash' | 'rebase' | 'merge'`，默认 `'squash'`），`projects.create` 与新增 `projects.update` 支持配置；
  - `packages/protocol/src/ws.ts`：`hello.capabilities` 新增可选 `merge_strategies?: true`；`run.merge` 新增可选 `strategy?: 'squash' | 'rebase' | 'merge'`（缺省按 `'squash'` 保持对旧 Runner 兼容；同步更新 `fixtures/ws-messages.json`）；
  - `crates/runner/src/git/` 实现 `squash`、`rebase`、`merge` 三种合并逻辑，仍强制校验 `head_sha` 一致、主 checkout 干净、当前位于 `default_branch`；发生冲突时中止合并/变基并将主 checkout 完整恢复原状，返回 `merge.conflict`。
- **合并冲突一键 AI 调解**：
  - 新增 oRPC `runs.resolveConflict({ runId })`：
    - 校验归属、校验目标 Run 处于 `awaiting_review` 且 `errorCode === "merge_conflict"`；
    - 在同一 Task 下创建 `parent_run_id = runId` 的新 `queued` Run，携带结构化反馈指示基于最新 `default_branch` 解决冲突并完整重跑 `.kipivo.toml` 检查；
    - 子 Run 完成后正常进入 `awaiting_review` 等待人工审批（绝不自动合入）。
  - Web / Desktop `DiffReviewPane` 与 Mobile Run 详情在出现 `merge_conflict` 时高亮展示「一键 AI 解冲突」按钮。

## 3. 验收标准

1. `ARCHITECTURE.md` 已同步更新合并策略与 WS 协议字段。
2. `packages/protocol/fixtures/ws-messages.json` 覆盖 `run.merge.strategy` 与 `capabilities.merge_strategies`，TS（Zod）+ Rust（serde）双向测试全绿。
3. `crates/runner` 集成测试覆盖 `squash` / `rebase` / `merge` 三种合并策略正常合入，以及冲突时中止恢复原状并返回 `merge_conflict`。
4. `apps/api` 单测覆盖：
   - 并行 Subagent 派生、跨空间项目越权拒绝、预算/审批策略继承、取消后丢弃过期子结果；
   - `runs.reject` 行级批注入库、同事务拼装子 Run `feedback` 及 `listReviewComments` 权限隔离；
   - `runs.resolveConflict` 非 `merge_conflict` 状态拒绝、合法状态生成子 Run 且不自动合并。
5. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
