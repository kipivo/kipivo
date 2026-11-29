# M17：GitHub PR 交付、隐藏 Git Ref Checkpoint 回滚与非阻塞 Subagents

> 前置条件：M16 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与协议红线**：
>
> - 修改 Runner WS 协议必须同步更新 `packages/protocol/fixtures/ws-messages.json` 并通过 TS（Zod）与 Rust（serde）双向测试。
> - Subagent 严格继承父 Bot 的 Workspace 权限与审批策略，绝不因派生子任务而绕过审批或扩大访问边界。

## 1. 目标

在本地 `squash` 合并之外补齐面向团队协作的 GitHub PR 交付路径，支持不污染分支历史的隐藏 Git Checkpoint 回滚，以及主 Bot 并行派生多 Subagent 干活而不阻塞对话的能力。

## 2. 交付清单

### 2.1 GitHub PR 交付模式（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks`）

- `runs.approve` 支持交付模式：`squash`（现有本地合并）与 `create_pr`（runner 推送分支至远端并由控制面通过已连接的 GitHub Integration 创建 PR，PR 正文自动附带 Run 摘要与 `.kipivo.toml` 检查结果）。
- `runs` 记录 `pr_url` 与 `pr_number`，在 `DiffReviewPane` 和 Mobile Run 详情中支持一键打开 PR。

### 2.2 隐藏 Git Ref Checkpoint 与一致回滚（`crates/runner` + `apps/api`）

- 每轮执行结束后，runner 在隐藏引用（如 `refs/kipivo/checkpoints/<run_id>`）保存代码快照，不向用户工作分支添加杂乱提交。
- 支持从对话流或 Run 列表回滚到指定 Checkpoint：回滚前校验对话与工作区状态一致性，无法安全回滚时明确拒绝并提示原因。

### 2.3 非阻塞多 Subagent 协作与跨 Agent 接力（`apps/api` + `packages/blocks` + `apps/mobile`）

- 主 Bot 的 `BotRuntime` 新增 `spawn_subagent` 工具：可在后台并行派生多个子任务在独立 Worktree / Sandbox 中执行，主对话保持随时可回复、不阻塞。
- 子任务结果汇总回父对话；若期间用户修改指令或取消，父 Bot 丢弃过期子结果。
- 支持同一 Bot 对话内按轮次切换执行器/模型接力（如规划与实现使用不同 Agent）。

## 3. 验收标准

1. `packages/protocol/fixtures/ws-messages.json` 覆盖新增 PR / Checkpoint 消息，TS 与 Rust 双向测试全绿。
2. `crates/runner` 单测覆盖隐藏 ref checkpoint 创建与回滚恢复、`create_pr` 分支推送（本地 bare remote 测试）。
3. `apps/api` 单测覆盖并行 Subagent 派生、权限继承、取消丢弃过期结果及 GitHub PR 创建（mock HTTP）。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
