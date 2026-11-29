# M17：GitHub PR 交付、隐藏 Git Ref Checkpoint 回滚与非阻塞 Subagents

> 前置条件：M16 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与协议红线**：
>
> - 修改任意 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json`，并通过 TS（Zod）与 Rust（serde）双向测试。
> - `run.start` 与所有 `S → R` 指令严禁新增可执行命令、路径或凭证字段；GitHub Push 凭证仅在受控短时效通道或既有 GitHub 集成授权下使用。
> - Subagent 严格继承父 Bot 的 Workspace 权限与审批策略，绝不因派生子任务而绕过审批或扩大访问边界。

## 1. 目标

在本地 `squash` 合并之外补齐面向团队协作的 GitHub PR 交付路径，支持不污染分支历史的隐藏 Git Checkpoint 回滚，以及主 Bot 并行派生多 Subagent 干活而不阻塞对话的能力。

## 2. 交付清单（施工级明细）

### 2.1 GitHub PR 交付模式（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks`）

- **Schema（`apps/api/src/db/schema/runs.ts`，`db:generate` 生成迁移）**：
  - `runs` 增加 `deliveryMode ('squash' | 'create_pr')`、`prUrl: text`、`prNumber: integer`。
- **协议扩展（`packages/protocol/src/rpc.ts` & `ws.ts`）**：
  - `runs.approve` 增加可选 `deliveryMode: z.enum(["squash", "create_pr"]).default("squash")`；
  - WS 新增 `S → R` `run.push { run_id, head_sha, remote_branch }` 与 `R → S` `push.succeeded { run_id, remote_branch, pushed_sha }` / `push.failed { run_id, error_code }`（错误码补充 `push_failed`、`github_not_connected`）。
- **执行流程**：
  - Runner 校验 `head_sha` 一致后执行 `git push origin <head_sha>:refs/heads/<remote_branch>`（不触碰本地 `default_branch` checkout）；
  - 控制面收到 `push.succeeded` 后调用已绑定的 GitHub Integration 创建 PR（正文含 Run 摘要与 `.kipivo.toml` 检查结果），写入 `prUrl` / `prNumber` 并经 `transitionRun()` 转为 `merged`（或 `pr_opened` 终态，在 `packages/protocol/src/run.ts` 明确定义转移）。
- **UI**：`DiffReviewPane` 与 Mobile Run 详情在项目绑定 GitHub 集成时提供「合并到本地」/「创建 GitHub PR」选择，完成后显示可点击 PR 链接。

### 2.2 隐藏 Git Ref Checkpoint 与一致回滚（`crates/runner` + `apps/api`）

- **Runner（`crates/runner/src/git/`）**：
  - 每轮执行 `snapshot` 成功后，在隐藏引用 `refs/kipivo/checkpoints/<run_id>` 记录快照提交（不向用户工作分支添加杂乱提交）。
  - 支持 `S → R` `run.restore_checkpoint { run_id, target_sha }`：校验目标 SHA 属于本仓库隐藏 checkpoint 且工作区安全后恢复，返回 `checkpoint.restored` / `checkpoint.failed`。
- **控制面与 UI**：
  - 回滚前校验对应 Bot 对话是否存在并发进行中的 Run（存在则拒绝回滚），成功后在对话流插入一条系统回滚记录卡片。

### 2.3 非阻塞多 Subagent 协作与跨 Agent 接力（`apps/api` + `packages/blocks` + `apps/mobile`）

- **数据模型**：`runs` 增加可选 `parentBotTurnId` / `subagentLabel`，标记同一父对话轮次派生的多个并行子 Run。
- **`BotRuntime` 工具扩展（`apps/api/src/agent/pi-tools.ts`）**：
  - 新增 `spawn_subagent({ title, prompt, projectId?, executor?, model? })`：在后台异步创建并派发子 Run，立即返回 `runId` 给父对话，**绝不阻塞用户继续发消息**；
  - 子 Run 完成后由控制面将结果摘要回调注入父 Bot 对话；若期间用户修改指令或主动取消，父 Bot 校验 turn 版本号并丢弃过期子结果。
- **跨 Agent 接力**：支持在 Bot 对话中单轮覆盖 `executor` / `model`（如先用架构模型规划，再切代码模型执行），并在 `AgentTimeline` 与消息卡片上展示本轮实际使用的执行器。

## 3. 验收标准

1. `packages/protocol/fixtures/ws-messages.json` 覆盖新增 PR / Checkpoint 消息，TS（Zod）与 Rust（serde）双向测试全绿。
2. `crates/runner` 单测覆盖：隐藏 ref checkpoint 创建与回滚、`git push` 到本地 bare remote 成功与失败处理。
3. `apps/api` 单测覆盖：`create_pr` 状态转移与 mock GitHub PR 创建、并行 Subagent 派生与权限继承、取消后丢弃过期子结果、回滚并发冲突拒绝。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
