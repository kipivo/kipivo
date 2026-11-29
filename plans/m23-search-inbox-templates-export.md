# M23：日常生产力收口（全局搜索、站内通知中心、Bot 模板、原始日志直看与数据导出）

> 前置条件：M22 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与边界红线**：
>
> - 全文搜索与数据导出严格按 `workspace_id` 与当前用户角色鉴权隔离，绝不跨空间泄漏数据。
> - Bot 模板导出与分享配置**严禁包含任何密钥、凭证、私有记忆或聊天记录**。
> - 不引入独立搜索引擎（Elasticsearch / Meilisearch），直接使用 PostgreSQL 原生 `tsvector` / `pg_trgm` 索引。

## 1. 目标

补齐长期日常重度使用中最常想念的 5 项高频“黏合剂”能力，完成整套 Kipivo 规划的最后一块拼图。

## 2. 交付清单（施工级明细）

### 2.1 全局全文搜索（`packages/protocol` + `apps/api` + `packages/blocks`）

- **数据库索引（Drizzle `db:generate`）**：为 `messages.content`、`tasks.title / prompt`、`runs.summary`、`memories.content` 建立 PostgreSQL GIN 索引（支持中英文子串与词元匹配）。
- **oRPC 接口**：`search.query({ workspaceId, q, kinds?: ('message' | 'task' | 'run' | 'memory')[], limit? })`，返回带高亮片段与跳转目标的结果列表。
- **前端集成**：直接接入现有 `Cmd+K` / `Ctrl+K` 命令面板（输入关键词实时检索历史对话、任务、Run 与 Memory，回车直达对应上下文）。

### 2.2 站内通知中心与免打扰（`apps/api` + `packages/blocks` + `apps/mobile`）

- **Schema**：新增 `notifications` 表（`id, user_id, workspace_id, kind ('approval_pending' | 'run_completed' | 'run_failed' | 'routine_report' | 'budget_alert'), title, body, target_path, read_at?, created_at`）及 `user_preferences` 的免打扰时段字段（`quiet_hours_start`, `quiet_hours_end`, `timezone`）。
- **oRPC 接口**：`notifications.list`、`notifications.markRead`、`notifications.markAllRead`；新通知写入时通过现有 SSE 推送未读计数失效。
- **UI**：Web / Desktop 顶栏新增通知铃铛（显示未读红点，弹出通知收件箱支持一键跳转与全部已读）；免打扰时段内仅记入站内收件箱，静默非紧急 Mobile 推送。

### 2.3 Bot 模板库与配置导入导出（`packages/blocks` + `packages/protocol`）

- 内置 4–6 个开箱即用 Bot 模板（如“代码审查员”、“Bug 定位与修复”、“每日巡检日报员”、“前端 UI 走查师”），新建 Bot 时支持一键选用并微调。
- 支持将任意 Bot 的纯配置（`name`、`rolePrompt`、`runtimeMode`、`defaultExecutor`、`approvalMode`、关联 Skill 名称）导出为带 `schemaVersion: 1` 的 JSON，并支持导入创建新 Bot（**强制剥离密钥、私有 Memory、聊天记录与绑定的 Runner ID**）。

### 2.4 Run 原始实时输出直看与步骤耗时分析（`crates/runner` + `packages/blocks`）

- `AgentTimeline` 增加「结构化步骤 / 原始终端输出」视图切换：展示带基础 ANSI 颜色清洗/渲染的原始日志流，支持页内关键字搜索与一键下载完整原始日志文本（大日志走 M11 文件流式下载）。
- 在时间线顶部展示**分阶段耗时拆解**（排队耗时 / Worktree 准备 / Executor 执行 / `.kipivo.toml` 各项检查 / 合并耗时），并在 `runs` 或聚合元数据中持久化，便于排查慢测试或卡顿命令。

### 2.5 Routines 进阶模式、快捷指令与工作台效率增强（`apps/api` + `packages/blocks` + `apps/mobile`）

- **Routines 双执行模式、条件静默与截止日期（参考 Rakazo）**：
  - `routines` 补 `execution_mode ('in_chat' | 'alongside')`、`only_notify_on_change (boolean)`、`ends_at (timestamptz?)`：
    - `in_chat`：在对话中顺延执行（若前序任务阻塞超 5 分钟自动转交或降级提醒）；
    - `alongside`：旁路准时执行并读取最近对话与上一次产出，仅汇报变化；
    - `only_notify_on_change = true`：巡检无异常/无实质产出时静默归档，不发推送与站内红点；
    - 到达 `ends_at` 前最后一次执行自动标记完结并停用 Routine。
- **自定义快捷指令（Slash Commands / Prompt Snippets）**：
  - 新增 `prompt_snippets` 表（`id, workspace_id, user_id, slug, title, template, scope ('personal' | 'workspace')`），在 Web / Desktop / Mobile 输入框键入 `/` 弹出自动补全（内置 `/fix-ci`、`/add-tests`、`/review-security` 等默认模板），大幅降低移动端打字成本。
- **对话列表 Activity 视图与置顶/归档/Snooze（参考 Rakazo）**：
  - 侧边栏支持在「常规列表（含置顶、归档、Snooze 稍后提醒抽屉）」与「近期活跃动态（Activity）」之间一键切换。
- **项目级配置覆盖与自定义快捷键（参考 T3 Code）**：
  - `projects` 支持项目维度覆盖默认模型、审批模式、默认审查 Bot；Web / Desktop 支持自定义核心快捷键（`j/k` 切文件、`c` 批注、`a` 批准、`r` 打回）与纯键盘焦点流。

### 2.6 一键数据导出、CLI 备份与主密钥轮换（`apps/api` + `crates/cli` + `packages/blocks`）

- 新增 `workspaces.export`：流式打包当前 Workspace 的用户可读归档（JSON/ZIP：Bot 配置、对话 Markdown、Memory、Skills、近期用量 CSV，**排除所有加密密钥与系统内部 token**），兑现自托管“数据完全归用户所有”的承诺。
- `crates/cli` 新增自托管运维命令：`kipivo backup export`（导出工作区脱敏配置快照）与文档化 `KIPIVO_ENCRYPTION_KEY` 主密钥重加密轮换脚本（`scripts/rotate-encryption-key.ts`）。

## 3. 验收标准

1. `apps/api` 单测覆盖：全文搜索跨空间隔离与中文关键词命中、通知已读/免打扰时段跳过推送、Bot 配置导出不含敏感字段断言、Routine `alongside` / `only_notify_on_change` / `ends_at` 行为、快捷指令作用域隔离、Workspace 数据导出流完整性与脱敏校验、主密钥轮换脚本加密前后密文解密一致性。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
3. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 Android Metro 导出通过。
4. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
