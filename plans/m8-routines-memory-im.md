# M8：Routines 定时任务、Space 隔离 Memory 与 IM 渠道网关

> 前置条件：M7 已合入 `main` 且 `bun run check` 全绿。
> **核心原则**：
>
> - Routines 保持为纯定时 Prompt，**不做可视化拖拽工作流编排**；
> - Memory 严格按 `workspace_id`（Space）隔离，**Memory 只是上下文，永远不是权限**；
> - IM 渠道适配器全部内聚在 `apps/api/src/channels/`，不拆新后端服务。

> **当前范围**：新增 IM 适配器与渠道扩展延后，近期验收优先覆盖原生 Mobile 的对话、派活和推送审批。

## 1. 目标

赋予 Bot 主动定时干活（Routines）、跨对话持续积累经验（Memory & Skills），以及在用户日常 IM 中直接对话和审批的能力。

## 2. 交付清单

### 2.1 Routines（定时例行任务）

- 新增 `routines` 表：`id, workspace_id, bot_id, name, cron, timezone, prompt, mode ('in_chat' | 'alongside'), ends_at?, enabled, next_run_at, last_run_at`。
- 在 `apps/api` 使用低频单实例调度器（Redis 锁，遵循 `AGENTS.md` 控制面周期任务约束）按 `next_run_at` 触发：
  - `alongside`：按点独立启动后台 run，完成后将摘要卡片发回 Bot 对话并推送手机；
  - `in_chat`：接入当前对话上下文执行；
  - 到 `ends_at` 的最后一次执行后自动关闭并在对话中说明。

### 2.2 Space 隔离 Memory & Skills

- 新增 `memories` 表（`id, workspace_id, bot_id?, scope ('bot' | 'workspace'), content, source_message_id?, created_at`）与 `skills` 表（`id, workspace_id, name, instructions, created_by_bot_id?`）。
- 严格访问边界：自动召回仅包含本 Bot 私有记忆与显式共享的同 Workspace 记忆，绝不跨 Workspace；Bot 创建的 Skill 默认仅限当前 Workspace 可见。
- 在 prompt 组装层显式标注记忆为参考上下文，测试验证记忆内容无法绕过审批模式或 `block` 规则。

### 2.3 IM 渠道网关（`apps/api/src/channels/`，已有实现）

- 定义轻量 `ChannelAdapter` 接口（收消息 webhook/polling、发消息、渲染审批交互按钮、处理按钮回调）。
- 新增 `channel_bindings` 表将外部群聊/私聊映射到 `workspace_id` + `bot_id`（需用户在 Web 端显式授权绑定）。
- 首期实现 1 个高价值 IM 适配器（如 Telegram Bot 或 飞书 / Slack，选一落地）：
  - 在 IM 发消息 → 写入同一条 `messages` 流并触发 Bot/Run；
  - 审批卡片同步渲染为 IM 交互按钮，点击直接调用同一审批校验逻辑，四端状态实时一致。

## 3. 验收标准

1. `apps/api` 单测覆盖：Routine 定时触发与 `ends_at` 自动结束、多实例锁防重复触发、Memory 跨空间隔离与不可提权验证、IM 适配器 webhook 验签与审批回调幂等（均使用 mock HTTP）。
2. Web / Desktop / Mobile 可管理 Bot 的 Routines、查看/清理 Memory、绑定/解绑 IM 渠道。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
