# M17A：灵活本地交付（无变更自动完成 / 保留本地分支）、Checkpoint 隔离恢复与时间线精修

> **执行顺序**：Wave 2 · 第 1 个（紧接 M16C / Wave 1 之后）。
> **前置条件**：M16C 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`packages/protocol/src/run.ts` 与 `apps/api/src/runners/runner-messages.ts`。
>
> **安全与协议红线**：
>
> - 本里程碑扩展了 `runs` 状态机与 Runner WS 协议（Checkpoint），**动手改代码前必须先更新 [ARCHITECTURE.md](../ARCHITECTURE.md)** 的状态机表与通信协议表。
> - 修改任意 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json`，并通过 TS（Zod）与 Rust（serde）双向测试；通过 `hello.capabilities.checkpoints` 保持对旧 Runner 向后兼容。
> - **`S → R` 指令严禁携带任何凭证、命令、环境变量或本机路径**。
> - 本里程碑**不包含** GitHub Push / 自动创建 PR（该能力已移入 [backlog-rfcs.md](backlog-rfcs.md) 远期 RFC），全部交付围绕本机隔离 Worktree 与 Git 分支展开，零外部 GitHub App 配置负担。
> - 严禁凭 Prompt 文本猜测是否跳过审核：**仅当**控制面持久化了 `diff` 与 `checks` Artifact、且客观满足 `diff.content.trim() === ""` 与 `diff.truncated === false` 时才自动进入 `completed`；只要存在非空 Diff 或 `diff.truncated === true`，一律照常进入 `awaiting_review`。
> - 所有 `runs` 状态转移统一走 `apps/api` 的 `transitionRun()`，Schema 变更统一用 `bun --filter @kipivo/api db:generate` 生成迁移。
> - 时间线 Markdown 渲染复用现有 `packages/blocks/src/bots/markdown.tsx` 安全组件（协议白名单、原始 HTML 转义、禁 `dangerouslySetInnerHTML`）；`apps/mobile` 严禁引用 `@kipivo/ui` / `@kipivo/blocks`。

## 1. 目标

把 Kipivo 本机 Git Worktree 交付闭环打磨到极致：

1. **无代码变更自动完成（`completed` 终态）**：只读问答、调研与巡检任务不再卡在「待审核」或弹出无意义的「批准并合并」按钮；
2. **保留本地分支交付（`keep_branch`）**：有代码变更时，除默认「合并到本地默认分支」外，允许用户一键「仅保留本地分支并完成」——不合并进 `default_branch`、不建 PR，方便在 IDE 中检出继续手改或做多方案并行实验；
3. **隐藏 Git Ref Checkpoint 隔离恢复**：为每次产出代码提交的 Run 记录隐藏 Checkpoint，支持恢复到隔离分支与隔离 Worktree 供检查，绝不篡改主 checkout 或默认分支；
4. **运行时间线可读性精修**：渲染安全 Markdown 代码块（带复制按钮）并去除最后一条 Agent 消息与完成摘要的重复展示。

## 2. 交付清单（施工级明细）

### 2.1 `runs` 状态机与 Schema 扩展（`packages/protocol` + `apps/api` + `packages/i18n`）

- **状态机明确定义（`packages/protocol/src/run.ts` + `ARCHITECTURE.md`）**：
  - `runStatus` 新增终态 `'completed'`：
    - 合法转移：`running → completed`（无代码变更自动完成）、`awaiting_review → completed`（用户审核后选择 `deliveryMode: "keep_branch"` 保留本地分支结单）；
    - `completed` 为终态（`isTerminal("completed") === true`），进入后 Runner 沿用既有终态清理机制（`run.cleanup` / `welcome.cleanup_run_ids`）清理隔离 Worktree、**保留本地 Git 分支**（`runs.branch`）与隐藏 Checkpoint ref；
  - `errorCode` 新增 `checkpoint_invalid`、`checkpoint_failed`（同步补齐 `packages/i18n/src/errors.ts` 与 `en.json` / `zh.json`）。
- **Schema（`apps/api/src/db/schema/runs.ts`，`db:generate` 生成迁移）**：
  - `runs` 新增：
    - `deliveryMode`（enum `'squash' | 'keep_branch'`，默认 `'squash'`）
    - `checkpointSha: text`（Run 产出有效 `head_sha` 时由 Runner 上报的隐藏 checkpoint 提交 SHA）
- **无代码变更客观分流（`apps/api/src/runners/runner-messages.ts`）**：
  - 收到 `run.finished(ok)` 并确认 `diff` 与 `checks` Artifact 均已落库后，读取 `diff` Artifact 的 `content` 与 `truncated`：
    - 若 `diff.truncated === false && diff.content.trim() === ""` → `transitionRun(tx, run.id, "running", "completed", patch, collect)`；
    - 否则 → 维持原路径 `transitionRun(tx, run.id, "running", "awaiting_review", patch, collect)`。
  - 无变更进入 `completed` 态**绝不创建** `merge_diff` 审批记录、不占待审批红点，推送文案改为轻量「任务已完成」；如伴随 `.kipivo.toml` 检查失败，仍在检查区域如实展示检查失败状态。
- **保留本地分支交付与追问逃生舱（`apps/api/src/runs.ts` + `apps/api/src/bots/bot-approvals.ts`）**：
  - `runs.approve` 扩展可选 `deliveryMode: z.enum(["squash", "keep_branch"]).default("squash")`：
    - 选择 `"keep_branch"` 时仍强制校验 `headSha` 一致、截断二次确认与既有审批策略，在单事务内经 `transitionRun(tx, run.id, "awaiting_review", "completed", { deliveryMode: "keep_branch" })` 结单、关闭关联待决 `merge_diff` 审批并触发终态 Worktree 清理，**不下发 `run.merge`**，本地分支 `runs.branch` 完整保留；
  - 任何 `completed` 态 Run（无论无变更还是 `keep_branch`）均支持发起带反馈追问 / 重跑（同 Task 下以 `parent_run_id = runId` + `feedback` 创建新 `queued` 子 Run）。

### 2.2 隐藏 Git Ref Checkpoint 与隔离分支安全恢复（`packages/protocol` + `crates/runner` + `apps/api`）

- **能力协商与 WS 消息（`packages/protocol/src/ws.ts` + `crates/runner/src/wire.rs` + `fixtures/ws-messages.json`）**：
  - `hello.capabilities` 新增可选布尔标志：`checkpoints?: true`；
  - `R → S` `run.finished(ok)` 新增可选 `checkpoint_sha?: sha`；
  - `S → R` `run.restore_checkpoint { run_id, target_sha }`（仅对声明 `checkpoints: true` 的 Runner 下发）；
  - `R → S` `checkpoint.restored { run_id, restored_sha, branch }` / `checkpoint.failed { run_id, error_code }`。
- **Runner（`crates/runner/src/git/`）**：
  - 每次执行产出有效 `head_sha` 后，写入隐藏引用 `refs/kipivo/checkpoints/<run_id>` 指向该提交（不向用户可见分支追加杂乱提交），并在 `run.finished(ok)` 上报 `checkpoint_sha`。
  - 收到 `run.restore_checkpoint { run_id, target_sha }` 后：
    - 校验 `refs/kipivo/checkpoints/<run_id>` 存在且指向 `target_sha`（防止任意 SHA 覆盖）；
    - **绝不修改 `local_path` 主 checkout 或 `default_branch`**，而是创建隔离恢复分支（如 `kipivo/restore/<run_id>-<suffix>`）及对应隔离 Worktree 恢复该快照，返回 `checkpoint.restored { run_id, restored_sha, branch }`（失败返回 `checkpoint.failed`）。
- **控制面 oRPC**：
  - 新增 `runs.restoreCheckpoint({ runId })`：校验 Workspace 归属、确认该 Bot/Project 当前无并发活跃 Run（`dispatching` / `running` / `merging`），下发指令并在完成后于 Bot 对话流写入系统恢复记录卡片（展示恢复分支名与 `restored_sha` 供用户检查）。

### 2.3 三端交付 UI 与时间线 Markdown 精修（`packages/blocks` + `apps/mobile`）

- **审核与交付面板（`packages/blocks/src/review/diff-review-pane.tsx` + `apps/mobile/src/app/runs/[runId].tsx` + `apps/mobile/src/run-status.tsx`）**：
  - `awaiting_review` 态提供两个清晰交付操作：**「批准并合并到本地（默认）」** 与 **「保留本地分支」**（`keep_branch`），以及「打回」；
  - `completed` 态：
    - 无代码变更完成：顶部徽章显示「已完成（无代码变更）」，隐藏合并按钮，以安全 Markdown 渲染最终答复摘要，并提供「继续追问 / 要求修改」入口；
    - `keep_branch` 完成：展示「已保留本地分支」徽章、分支名（`run.branch`）与一键复制 `git checkout <branch>` 命令按钮（复用 `HostProvider.copyText`），以及「基于此分支继续追问」入口；
  - 历史包含 `checkpointSha` 的已完成 Run 提供「恢复到隔离分支」操作与确认提示；确认 Mobile「任务」Tab 置顶的「待审批」区块不列出 `completed` Run。
- **运行时间线精修（`packages/blocks/src/timeline/timeline-event.tsx` & `agent-timeline.tsx`）**：
  - 将 `agent.message` 事件内容与执行器完成摘要接入 `packages/blocks/src/bots/markdown.tsx`（含围栏代码块语言标识、一键复制按钮、GFM 表格横向滚动与危险链接/原始 HTML 防护）；
  - 当执行器完成步骤的 `summary` 与时间线中最后一条 `agent.message` 文本规范化后完全一致（或为其前缀/完全包含）时，完成卡片仅展示状态、耗时与提交 SHA 等元信息，不再重复渲染整段相同正文。

## 3. 验收标准

1. `ARCHITECTURE.md` 状态机表与 Runner WS 协议表已同步登记 `completed` 终态、`keep_branch` 交付模式与 Checkpoint 消息。
2. `packages/protocol/fixtures/ws-messages.json` 覆盖全部新增 Checkpoint WS 消息，TS（Zod）与 Rust（serde）双向契约测试全绿；`packages/protocol` 状态转移单测覆盖 `running → completed`、`awaiting_review → completed` 与 `completed` 终态不可再转移。
3. `crates/runner` 集成测试覆盖：隐藏 ref `refs/kipivo/checkpoints/<run_id>` 创建、非法 SHA 拒绝、恢复到隔离分支与隔离 Worktree 且主 checkout/`default_branch` 保持原状。
4. `apps/api` 单测覆盖：
   - 空 `diff`（`truncated: false`）自动转 `completed`、不创建 `merge_diff` 审批、触发 Worktree 清理、`runs.approve` 拒绝；
   - 非空 `diff` 或 `truncated: true` 正常进入 `awaiting_review`；
   - `runs.approve({ deliveryMode: "keep_branch", headSha })` 校验 `headSha` 与截断确认后直接转 `completed`、不下发 `run.merge`、关闭审批并触发清理；
   - `completed` 态发起带反馈追问正确生成子 Run；
   - 存在活跃 Run 时拒绝 `runs.restoreCheckpoint`。
5. `packages/blocks` 单测覆盖：`DiffReviewPane` 在无变更 `completed` 与 `keep_branch` 态的展示与按钮显隐；`AgentTimeline` 的 Markdown 渲染、危险链接拦截与重复摘要去重。
6. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
