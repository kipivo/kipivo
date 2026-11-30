# M20：日常生产力收口（全文搜索、通知中心、Bot 模板、Routines 进阶、快捷指令与备份导出）

> **执行顺序**：Wave 3 · 第 4 个（紧接 M19B 之后）。
> **前置条件**：M19B 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与边界红线**：
>
> - 全文搜索与数据导出严格按 `workspace_id` 鉴权隔离，绝不跨空间泄漏数据。
> - Bot 模板导出与 Workspace 数据导出**严禁包含任何密钥、凭证、私有 token 或系统敏感字段**。
> - 不引入独立搜索引擎（Elasticsearch / Meilisearch），直接使用 PostgreSQL 原生 `tsvector` / `pg_trgm` 索引。
> - **避免重复建列**：`routines` 表在 `apps/api/src/db/schema/bots.ts` 中**已存在** `mode ('in_chat' | 'alongside')` 与 `ends_at`，本里程碑仅新增尚未实现的字段，严禁重复创建。
> - **环境变量名对齐**：主密钥轮换脚本必须使用现有 [`ARCHITECTURE.md`](../ARCHITECTURE.md) 约定的 `KIPIVO_CREDENTIALS_SECRET`（兼容回退 `BETTER_AUTH_SECRET`），不要发明新名称。

## 1. 目标

补齐个人与小团队长期高频使用的生产力「黏合剂」：全站搜索、站内通知与免打扰、开箱即用 Bot 模板、定时巡检静默去噪、移动端友好的 `/` 快捷指令、工作台置顶/归档/键盘流，以及完整数据导出与主密钥轮换。

## 2. 交付清单（施工级明细）

### 2.1 全局全文搜索（`packages/protocol` + `apps/api` + `packages/blocks`）

- **数据库索引（Drizzle `db:generate`）**：启用 `pg_trgm` 并为 `messages.content`、`tasks.title`、`tasks.prompt`、`runs.summary`、`memories.content` 建立 PostgreSQL GIN 索引（兼顾中英文子串与词元匹配）。
- **oRPC 接口**：`search.query({ workspaceId, q, kinds?: ('message' | 'task' | 'run' | 'memory')[], limit? })`，返回带截断高亮片段与目标跳转路由的结果列表。
- **前端集成**：直接接入现有 `Cmd+K` / `Ctrl+K` 命令面板（`packages/blocks/src/workspace-command.tsx`），输入关键词实时检索历史对话、任务、Run 与 Memory，回车直达上下文。

### 2.2 站内通知中心与免打扰时段（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`）

- **Schema（`db:generate`）**：
  - 新增 `notifications` 表：`id, user_id, workspace_id, kind ('approval_pending' | 'run_completed' | 'run_failed' | 'routine_report' | 'budget_alert'), title, body, target_path, read_at?, created_at`（建 `(user_id, workspace_id, created_at)` 索引）；
  - `user_preferences`（`apps/api/src/db/schema/settings.ts`）新增免打扰字段：`quiet_hours_start: text?`（`HH:MM`）、`quiet_hours_end: text?`、`quiet_timezone: text?`。
- **oRPC 与推送联动**：
  - 新增 `notifications.list`、`notifications.markRead`、`notifications.markAllRead`；新通知落库后通过现有 `workspace:<id>` SSE 失效未读计数；
  - `apps/api/src/push.ts` 在发送常规 Mobile Push 前检查免打扰时段：命中免打扰时仅写站内通知收件箱，静默非紧急推送。
- **UI**：Web / Desktop 侧边栏/顶栏新增通知铃铛（未读红点 + 弹出收件箱 + 全部已读）；Mobile「我的」偏好设置补充免打扰时段配置。

### 2.3 Bot 模板库与配置导入导出（`packages/protocol` + `packages/blocks`）

- 内置 4–6 个开箱即用中英双语 Bot 模板（如“代码审查员”、“Bug 定位与修复”、“每日巡检日报员”、“前端 UI 走查师”），新建 Bot 时支持一键选用并微调。
- 支持将任意 Bot 的纯配置（`schemaVersion: 1`：`name`, `rolePrompt`, `runtimeMode`, `defaultExecutor`, `approvalMode`, 关联 Skill 名称列表）导出为 JSON，并支持校验导入创建新 Bot（**强制剥离密钥、私有 Memory、聊天记录与绑定的 Runner/Project ID**）。

### 2.4 Routines 进阶、快捷指令（`/` Snippets）与工作台效率增强（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`）

- **Routines 增量完善（复用现有 `mode` 与 `endsAt`）**：
  - `routines` 表仅新增 `only_notify_on_change: boolean`（默认 `false`）；
  - `in_chat` 模式检测到同 Bot 前序对话/Run 阻塞超 5 分钟时自动延后或写入提醒避免并发踩踏；
  - `only_notify_on_change = true` 时，巡检结果无实质变更/无异常则静默归档，不发推送与站内红点；
  - 到达 `ends_at` 的最后一次触发完成后自动将 `enabled` 置 `false` 并记录完结摘要。
- **自定义快捷指令（Prompt Snippets）**：
  - 新增 `prompt_snippets` 表：`id, workspace_id, user_id, slug, title, template, scope ('personal' | 'workspace'), created_at`（同作用域下 `slug` 唯一）；
  - oRPC：`snippets.list` / `create` / `update` / `remove`；
  - Web / Desktop / Mobile 对话与派活输入框键入 `/` 弹出自动补全（附带内置默认模板如 `/fix-ci`、`/add-tests`、`/review-security`），显著降低移动端打字成本。
- **对话列表置顶 / Snooze 与快捷键**：
  - `bots` 表新增 `pinned_at: timestamptz?`、`snoozed_until: timestamptz?`，侧边栏支持置顶排序、Snooze 稍后提醒折叠与一键切换 Activity 视图；
  - `projects` 新增可选项目级覆盖：`default_model`、`default_approval_mode`；
  - Web / Desktop 审核视图补齐键盘流快捷键（`j/k` 切文件、`c` 添加行批注、`a` 批准、`r` 打回，输入框聚焦时自动禁用防误触）。

### 2.5 一键数据导出、CLI 备份与主密钥轮换（`apps/api` + `crates/cli` + `scripts/` + `packages/blocks`）

- 新增 `workspaces.export`（或鉴权流式下载端点 `GET /api/workspaces/:workspaceId/export`）：流式打包当前 Workspace 的用户可读归档（ZIP/JSON：Bot 配置、对话 Markdown、Memory、Skills、近期用量 CSV，**严格排除所有加密密钥、OAuth token 与 `runner_tokens`**）。
- `crates/cli` 新增 `kipivo backup export`。每次由 Workspace 所有者在同源浏览器显式确认，控制面签发短时、绑定目标 Workspace、单次消费的导出授权。现有 `runner_token` 权限保持原样。CLI 在 Unix 以 `0600` 创建归档；
- Workspace 导出按字段白名单排除所有系统凭证、加密密文、OAuth token、`runner_tokens` 及 Webhook secret。导出保留自由文本正文，并统一脱敏可识别的 Bearer、API key、token 与 PEM 私钥格式。归档清单提示用户妥善保管可能曾手动写入正文的个人秘密；
- 新增 `scripts/rotate-encryption-key.ts`（读取 `OLD_KIPIVO_CREDENTIALS_SECRET` 与 `NEW_KIPIVO_CREDENTIALS_SECRET`，在事务中重加密 `provider_credentials`、`mcp_servers`、`webhook_triggers` 中的全部密文）并文档化步骤。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 全文搜索跨空间隔离与中英文关键词命中；
   - 通知列表/标记已读与免打扰时段跳过常规推送（跨午夜时段边界）；
   - Routine `only_notify_on_change` 静默归档与 `ends_at` 自动停用；
   - `prompt_snippets` 作用域隔离与重名冲突校验；
   - Workspace 导出流完整性与零敏感字段断言；
   - `rotate-encryption-key.ts` 重加密前后全部密文解密一致性测试。
2. `packages/blocks` 单测覆盖 Bot 配置导出剥离敏感字段与导入校验。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
