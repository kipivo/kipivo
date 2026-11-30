# M17A：GitHub PR 交付与隐藏 Git Ref Checkpoint 回滚

> **执行顺序**：Wave 2 · 第 1 个（建议在 `release-beta.md` R1–R4 验证完成后启动）。
> **前置条件**：M16C 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与协议红线**：
>
> - 本里程碑扩展了 `runs` 状态机与 Runner WS 协议，**动手改代码前必须先更新 [ARCHITECTURE.md](../ARCHITECTURE.md)** 的状态机表与通信协议表。
> - 修改任意 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json`，并通过 TS（Zod）与 Rust（serde）双向测试。
> - **`S → R` 指令严禁携带任何凭证、命令、环境变量或本机路径**。GitHub Push 凭证绝不通过 WS `run.push` 下发，必须由 Runner 使用 `runner_token` 经 HTTPS 专用短期端点按 Run 换取，并仅在子进程内存中使用（绝不落盘、不进日志）。
> - 向后兼容滚动部署：通过 `hello.capabilities` 协商新能力，控制面先部署时不向未声明能力的旧 Runner 下发 `run.push` / `run.restore_checkpoint`。
> - 所有 `runs` 状态转移只走 `apps/api` 的 `transitionRun()`，Schema 变更统一用 `bun --filter @kipivo/api db:generate` 生成迁移。

## 1. 目标

在本地 `squash` 合并之外补齐面向团队协作的 **GitHub PR 交付** 路径，并为每次成功执行的 Run 建立不污染用户分支历史的 **隐藏 Git Ref Checkpoint** 与一致回滚能力。

## 2. 交付清单（施工级明细）

### 2.1 状态机与 Schema 扩展（`packages/protocol` + `apps/api`）

- **状态机明确定义（`packages/protocol/src/run.ts` + `ARCHITECTURE.md`）**：
  - `runStatus` 新增中间态 `pushing` 与终态 `pr_opened`：
    - `awaiting_review → pushing`（用户选择 `deliveryMode: "create_pr"` 批准，且 `headSha` 一致、截断已确认）；
    - `pushing → pr_opened`（Runner 上报 `push.succeeded` 且控制面创建/复用 GitHub PR 成功）；
    - `pushing → awaiting_review`（Runner 上报 `push.failed`、GitHub PR 创建失败，或 Runner 失联超过 `RUNNER_LOST_GRACE_MS`，分别记录 `push_failed` / `github_not_connected` / `runner_lost`，修复后可重试）；
  - `errorCode` 新增 `push_failed`、`github_not_connected`、`checkpoint_invalid`、`checkpoint_failed`（同步补齐 `packages/i18n/src/errors.ts` 与 `en.json` / `zh.json`）。
  - `pr_opened` 归为终态（`isTerminal("pr_opened") === true`），进入后 Runner 自动清理 worktree 并保留隐藏 checkpoint ref。
- **Schema（`apps/api/src/db/schema/runs.ts`，`db:generate` 生成迁移）**：
  - `runs` 新增：
    - `deliveryMode`（enum `'squash' | 'create_pr'`，默认 `'squash'`）
    - `prUrl: text`
    - `prNumber: integer`
    - `checkpointSha: text`（Run 成功完成时由 Runner 上报的隐藏 checkpoint 提交 SHA）

### 2.2 Runner WS 协议与 Push 短期换票（`packages/protocol` + `apps/api` + `crates/runner`）

- **能力协商（`packages/protocol/src/ws.ts` + `crates/runner/src/wire.rs`）**：
  - `hello.capabilities` 新增可选布尔标志：`pr_push?: true`、`checkpoints?: true`。
- **新增 WS 消息（全部 `snake_case`，同步更新 `packages/protocol/fixtures/ws-messages.json`）**：
  - `S → R` `run.push { run_id, head_sha, remote_branch }`（仅对声明 `pr_push: true` 的 Runner 下发；意图中途断线由 DB `status = 'pushing'` 重连后补发）；
  - `R → S` `push.succeeded { run_id, remote_branch, pushed_sha }` / `push.failed { run_id, error_code }`；
  - `R → S` `run.finished(ok)` 新增可选 `checkpoint_sha?: sha`；
  - `S → R` `run.restore_checkpoint { run_id, target_sha }`（仅对声明 `checkpoints: true` 的 Runner 下发）；
  - `R → S` `checkpoint.restored { run_id, restored_sha }` / `checkpoint.failed { run_id, error_code }`。
- **安全的 Git Push 鉴权机制（`apps/api/src/runners/` + `crates/runner/src/git/`）**：
  - 新增受 `runner_token` 鉴权的端点 `POST /api/runner/runs/:runId/git-credential`：
    - 校验该 Run 归属当前 Runner 且当前处于 `pushing` 状态；
    - 若项目所在 Workspace 已配置 GitHub 集成凭证，返回 `{ mode: "token", username: "x-access-token", token, expiresAt }`（不记录日志、`Cache-Control: no-store`）；若未配置则返回 `{ mode: "local" }`，由 Runner 回退本机 Git credential helper。
  - Runner 校验本地分支头与 `head_sha` 一致后，通过临时一次性 `GIT_ASKPASS`（或内存凭据辅助脚本，用完即删，严禁把 token 拼进 remote URL 或日志）执行 `git push origin <head_sha>:refs/heads/<remote_branch>`，**绝不触碰 `local_path` 的主 checkout 与 `default_branch`**。
- **控制面创建 PR（`apps/api/src/integrations/`）**：
  - 收到 `push.succeeded` 后，控制面通过 `integrationFetch` 调用 GitHub REST API 创建 PR（标题取 Task 标题，正文含 Run 摘要与 `.kipivo.toml` 检查结果；若同分支已存在打开的 PR 则幂等复用），写入 `prUrl` / `prNumber` 并经 `transitionRun(pushing → pr_opened)` 提交。

### 2.3 隐藏 Git Ref Checkpoint 与安全回滚（`crates/runner` + `apps/api` + `packages/blocks`）

- **Runner（`crates/runner/src/git/`）**：
  - 每次执行产出有效 `head_sha` 后，写入隐藏引用 `refs/kipivo/checkpoints/<run_id>` 指向该提交（不向用户可见分支追加杂乱提交），并在 `run.finished(ok)` 上报 `checkpoint_sha`。
  - 收到 `run.restore_checkpoint { run_id, target_sha }` 后：
    - 校验 `refs/kipivo/checkpoints/<run_id>` 存在且指向 `target_sha`（防止任意 SHA 覆盖）；
    - 校验目标分支/工作区干净且合法，创建或恢复对应回滚点，返回 `checkpoint.restored` 或 `checkpoint.failed`。
- **控制面与 UI**：
  - 新增 oRPC `runs.approve` 扩展可选 `deliveryMode: z.enum(["squash", "create_pr"]).default("squash")`；
  - 新增 oRPC `runs.restoreCheckpoint({ runId })`：校验 Workspace 归属、确认该 Bot/Project 当前无并发活跃 Run（`dispatching` / `running` / `merging` / `pushing`），下发指令并在完成后于 Bot 对话流写入系统回滚记录卡片；
  - `DiffReviewPane` 与 Mobile Run 详情在支持 PR 交付时提供「合并到本地」/「创建 GitHub PR」选项，完成后展示可点击 PR 链接；历史已完成 Run 提供「恢复 Checkpoint」操作与确认提示。

## 3. 验收标准

1. `ARCHITECTURE.md` 状态机表与 Runner WS 协议表已同步更新。
2. `packages/protocol/fixtures/ws-messages.json` 覆盖全部新增 WS 消息，TS（Zod）与 Rust（serde）双向契约测试全绿。
3. `crates/runner` 集成测试覆盖：
   - 隐藏 ref `refs/kipivo/checkpoints/<run_id>` 创建、非法 SHA 拒绝与正常回滚；
   - `git push` 到本地 bare remote 成功、远程拒绝失败处理，以及 token 不出现在进程参数/日志/git config 中。
4. `apps/api` 单测覆盖：
   - `awaiting_review → pushing → pr_opened` 与失败回退 `awaiting_review` 状态转移穷举；
   - `POST /api/runner/runs/:runId/git-credential` 非 `pushing` 状态与跨 Runner 越权拦截；
   - mock GitHub PR 创建与重传幂等；
   - 回滚前存在活跃 Run 时拒绝恢复。
5. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
6. `apps/mobile` typecheck/Android export 与 `apps/desktop/src-tauri` cargo check/test 全绿。
