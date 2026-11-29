# M24：Proof-of-Work 深化、多 Bot 协作与可分享交付

> 前置条件：M23 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与边界红线**：
>
> - 本机安全红线不变：`run.start` 与 `run.merge` 绝不携带命令、环境变量或路径；合并策略仅限协议枚举（`squash | rebase | merge`），预览产物声明必须从 `base_sha` 的 `.kipivo.toml` 读取。
> - 修改任意 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json` 并通过 TS（Zod）与 Rust（serde）双向契约测试。
> - Guest Links 与 Bot Pages 分享链接默认关闭、严格只读、不暴露任何私钥/环境变量/其他空间数据，并支持随时吊销与过期时间。
> - 修改 Drizzle schema 后统一用 `bun --filter @kipivo/api db:generate` 生成迁移，不手写迁移快照。

## 1. 目标

把 Kipivo 最具差异化的「**审查 → 打回 → 沉淀 → 协作 → 交付**」闭环做到极致，并吸收 Rakazo（多 Bot 群聊、Bot Pages）与 T3 Code（只读 Guest Links）的杀手级体验。

## 2. 交付清单（施工级明细）

### 2.1 Diff 行级批注打回（Inline Comments）（`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`）

- **Schema（`apps/api/src/db/schema/` + `db:generate`）**：
  - `run_review_comments`：`id, run_id, author_user_id, file_path, line_start, line_end, side ('old' | 'new'), body, created_at`。
- **oRPC 与状态流转**：
  - `runs.reject` 扩展支持可选 `inlineComments: Array<{ filePath, lineStart, lineEnd, side, body }>`；
  - 落库后，在同事务创建子 Run 时将整段 `feedback` 与结构化 `file:line + comment` 列表一并拼装进子 Run 的上下文（不破坏 `run.start` 协议安全边界）。
- **UI**：`DiffReviewPane`（Split/Unified 视图均支持）点击行号或拖选行区间添加批注草稿，统一点击「打回修改」打包提交；Mobile 端支持按文件快速附带行号批注。

### 2.2 多合并策略与合并冲突一键 AI 调解（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks`）

- **多合并策略**：
  - `projects` 新增 `merge_strategy ('squash' | 'rebase' | 'merge')`（默认 `squash`）；
  - `run.merge` 增加 `strategy: 'squash' | 'rebase' | 'merge'`（仍强校验 `head_sha`、工作区干净、位于 `default_branch`；同步更新 `fixtures/ws-messages.json`）；
  - `crates/runner` 实现对应 Git 合并逻辑，冲突时中止并恢复主 checkout 原状，返回 `merge_conflict`。
- **合并冲突一键 AI 调解**：
  - 当 Run 因 `merge_conflict` 退回 `awaiting_review` 时，前端展示「一键 AI 解冲突」按钮；
  - 调用 `runs.resolveConflict({ runId })`：服务端在同 task 下创建 `parent_run_id = runId` 的新 `queued` run，提示基于最新 `default_branch` 合并解冲突并重跑 `.kipivo.toml` 全部检查，完成后重新进入 `awaiting_review` 等待人工拍板（绝不跳过审核自动合入）。

### 2.3 前端视觉预览与前后对比 Artifact（`crates/runner` + `apps/api` + `packages/blocks` + `apps/mobile`）

- `.kipivo.toml`（从 `base_sha` 读取）支持可选 `[preview]` 声明（如 `before_cmd` / `after_cmd` / `artifacts = [".kipivo-preview/*.png"]`，受超时与单文件大小上限限制）；
- Runner 将匹配的图片/静态预览包通过 M11 对象存储上传为 `kind = 'visual_preview'` Artifact；
- Web / Desktop / Mobile 的 `DiffReviewPane` 渲染「Before / After」并排或滑块视觉对比卡片，支持手机端直观预览 UI 改动再决定批准。

### 2.4 打回反馈自动沉淀 Memory / Skill（`apps/api` + `packages/blocks`）

- 每次用户提交 `runs.reject`（含整体反馈或行级批注）后，后台异步（或轻量摘要调用）提炼 1–2 条可复用的项目规范建议，写入 `memory_suggestions`（`id, workspace_id, project_id, source_run_id, suggested_content, target_kind ('memory' | 'skill'), status ('pending' | 'accepted' | 'dismissed'), created_at`）；
- 审批流中弹出轻提示卡片，经用户**一键确认**后才写入该项目共享 Memory 或 Skill（绝不静默污染 Memory）。

### 2.5 双 Bot 接力预审（Coder → 只读 Reviewer Bot）（`apps/api` + `packages/protocol` + `packages/blocks`）

- `projects` 新增可选 `reviewer_bot_id`（必须指向只读权限 Bot）；
- 当执行型 Run 产出 Diff 与检查结果并进入 `awaiting_review` 前（或并行挂起展示），自动触发一次只读 Reviewer Bot 预审，生成结构化风险摘要（安全边界、缺失测试、破坏性变更、置信度）存为 `kind = 'ai_review'` Artifact；
- 推送到手机和工作台审批卡片顶部，让人先看摘要再看重点 Diff 拍板。

### 2.6 多 Bot 群聊（Group Chats & `@mention` 协作，参考 Rakazo）（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`）

- **Schema**：
  - `bot_groups`：`id, workspace_id, name, description, created_by, created_at`；
  - `bot_group_members`：`(group_id, bot_id)` 联合主键；
  - `messages` 支持 `group_id`（与单 Bot 对话互斥）及 `mentions: string[]`（被 `@` 的 Bot ID）。
- **编排规则**：
  - 用户在群聊 `@` 一个或多个 Bot（或由群主 Bot 分工 `@` 其他 Bot）时，各自独立异步响应，互不阻塞对话；
  - 严格继承各自 Bot 的工具权限、Space 隔离边界与审批规则（群聊中绝不泄露某个 Bot 的私有 Memory）。

### 2.7 Bot Pages（可分享交互式看板/报告，参考 Rakazo）与 Guest Links（只读访客分享，参考 T3 Code）（`apps/api` + `apps/web` + `packages/blocks`）

- **Bot Pages**：
  - 新增 `pages` 表（`id, workspace_id, bot_id, title, kind ('markdown' | 'html_sandbox'), content, created_at, updated_at`）；
  - Bot 可调用内置工具生成/更新文档或交互式仪表盘页面，在工作台全屏打开并继续针对页面追问（HTML 渲染强制在隔离 `iframe sandbox` 且独立 CSP 下运行，禁同源 Cookie 访问）。
- **Guest Links（只读访客链接）**：
  - 新增 `share_links` 表（`id, workspace_id, target_kind ('run' | 'page'), target_id, token_hash, expires_at?, revoked_at?, created_by, created_at`）；
  - 新增公开只读 SSR 路由 `/share/$token`（不加载工作台登录态与敏感字段）：展示 Run 的脱敏时间线、Diff、检查徽章、视觉对比图，或展示 Bot Page，方便发给无账号的同事/客户评审；支持在设置页一键吊销。

## 3. 验收标准

1. `packages/protocol` 与 `crates/runner` 的 `fixtures/ws-messages.json` 双向契约测试覆盖新增 `run.merge.strategy` 字段。
2. `crates/runner` 集成测试覆盖 `squash` / `rebase` / `merge` 三种合并策略与冲突中止恢复，以及从 `base_sha` 读取 `.kipivo.toml` 视觉预览配置（篡改 worktree 内配置无效）。
3. `apps/api` 单测覆盖：
   - 行级批注打回正确注入子 Run 上下文；
   - `merge_conflict` 触发 `resolveConflict` 生成子 Run 且不会自动合入；
   - 打回沉淀建议需用户显式确认才入库 Memory；
   - 只读 Reviewer Bot 预审摘要写入 `ai_review` Artifact；
   - 多 Bot 群聊 `@mention` 路由与私有 Memory 隔离；
   - Guest Link 过期/吊销返回 `404`，且严格不泄露环境变量/密钥/跨空间数据；Bot Page 渲染隔离沙箱 CSP 校验。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
