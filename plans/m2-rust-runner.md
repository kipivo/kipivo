# M2：Rust 本机引擎 (`crates/runner`) 与 CLI (`crates/cli`)

> 前置条件：M1 已完成且 `bun run check` 全绿。上游权威规范：[PLAN.md](../PLAN.md)、[AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：本阶段只做 `crates/runner`、`crates/cli` 与 `scripts/smoke-runner.ts`；**不做**前端包和桌面端；模型/Agent 厂商名只允许出现在 executor 适配器模块内。

## 1. 目标

实现可独立编译运行的单一静态二进制 `kipivo`（CLI + 常驻守护进程 `kipivod`），跑通“Device Flow 登录 → 绑定本地仓库 → WS 反连 → Worktree 隔离执行 → `.kipivo.toml` 检查与 Diff 上报 → 打回子 run 迭代 → `squash` 合并”完整无 UI 闭环，并将冒烟脚本接入 CI。

## 2. 交付清单

### 2.1 `crates/runner`

- **编码风格**：遵循 `AGENTS.md`，业务代码优先 `String` / `Arc` / `.clone()`，避免过度复杂生命周期。
- **跨语言契约类型与测试**：
  - 定义与 `packages/protocol` 严格对齐的 WS 消息 Rust 类型（`protocol_version: 1`）。
  - 编写 `cargo test` 单元测试读取 `packages/protocol/fixtures/ws-messages.json`，完成 `serde_json` 反序列化 + 再序列化双向契约校验。
- **单实例锁与本机配置**：
  - `~/.kipivo/daemon.lock` 保证单机单实例。
  - `~/.kipivo/credentials`（权限 `0600`）保存 `runner_token` 与 API 地址。
  - `~/.kipivo/config.toml` 按 `project_id` 保存 `local_path`、`repo_url` 和 `default_branch`。
  - 执行前校验 `local_path` 存在且 git remote 与 `projects.repo_url` 一致，否则拒绝执行并上报 `failed(binding_invalid)`。
- **Git Worktree 与合并引擎**：
  - Worktree 统一建在 `~/.kipivo/worktrees/<project_id>/<run_id>`，绝不放进用户仓库目录。
  - 支持从 `default_branch` 或父 run 的 `parent_head_sha` 创建独立分支与 worktree。
  - 终态（`merged` / `rejected` / `failed` / `cancelled` 或 `welcome` 通知的终态列表）自动清理 worktree，保留分支。
  - Diff Artifact 始终基于 `git merge-base default_branch head_sha` 生成 Unified Diff（包含打回后的子 run），保证审核所见与实际合入一致。
  - 仅实现 `squash` 合并：校验 `head_sha` 一致、主 checkout 工作区干净且处于 `default_branch`（否则报 `checkout_dirty` / `not_on_default_branch`），冲突时中止并恢复原状返回 `merge_conflict`，成功返回 `merge.succeeded{merged_sha}`。
- **检查执行与安全边界**：
  - 从 `base_sha` 读取仓库根目录 `.kipivo.toml` 的 `[checks]`，绝不从 worktree 工作区读取（防止 executor 篡改检查配置）。
  - 单个 run 和单个检查均带超时控制（超时杀整个进程组）与输出截断。 优先使用提供安全 API 的库管理进程组，保留 `unsafe_code = "forbid"`。确需直接调用系统接口时，再将 workspace lint 改为 `deny`，仅在最小的适配层允许 `unsafe`，并用 `SAFETY` 注释说明安全条件。
  - 传给 executor 与检查进程的环境变量走白名单，`runner_token` 绝不传入。
- **`AgentExecutor` 抽象**：
  - 定义 `AgentExecutor` trait（预留未来扩展）。
  - 实现 1 个确定性 `MockExecutor`（根据 `prompt` / `feedback` 对仓库做可预期文件修改并输出结构化事件，供冒烟与 M4 E2E 使用）。
  - 实现 1 个真实外部 Coding Agent CLI 适配器（通过能力探测上报到 `hello.capabilities.executors`）。
- **WS 客户端与事件 Spool**：
  - 自动重连（指数退避）与 `ping / pong` 心跳。
  - 首包发 `hello`（含 `capabilities` 与 `active_runs[{run_id, last_acked_seq}]`），处理 `welcome` 续传与终态清理。
  - 事件先追加写入本地 spool `~/.kipivo/runs/<run_id>/events.jsonl`，每 100ms 或 20 条批量发送 `events`，收到 `ack(seq)` 后清理已确认记录；重连后从 `last_acked_seq + 1` 重放。
  - 发送 `run.finished{ok}` 前，上报 `diff` 和 `checks` 两种 artifact。零改动时上报 `content: ""` 的 `diff`，没有 `.kipivo.toml` 或没有配置检查时上报 `content: "[]"` 的 `checks`。API 在两种 artifact 都入库后才接受成功完成消息。
  - 对同一 `run_id` 的 `run.start` / `run.cancel` / `run.merge` 指令保持幂等。

### 2.2 `crates/cli`

- 单二进制名 `kipivo`：
  - `kipivo login`：执行 Device Flow，引导浏览器确认后注册 runner 并写入 `~/.kipivo/credentials`（0600）。
  - `kipivo link`：在本地 git 仓库目录执行，读取 Git remote 和默认分支，用 runner token 调用 `binding.link({ repoUrl, defaultBranch, localPath })` 匹配或创建项目，再用返回的 `project.id`、`project.repoUrl` 和 `project.defaultBranch` 更新本机配置。
  - `kipivo daemon`：前台/常驻运行 `kipivod`（支持 `--executor mock` 或环境变量开关以便测试）。
  - `kipivo status`：查看登录态、daemon 运行状态与已绑定项目列表。

### 2.3 端到端冒烟脚本与 CI

- `scripts/smoke-runner.ts`：
  - 启动临时目录初始化 git 仓库（含 `.kipivo.toml`），通过 Dev Login 获取会话并签发 runner token。
  - 启动真实 `kipivo daemon`（`MockExecutor`），执行 `kipivo link`。
  - 创建任务并触发 run → 验证事件流与 Diff/检查结果入库 → 打回并填反馈 → 子 run 执行完成 → 批准合并 → 验证改动已 `squash` 合入临时仓库的 `default_branch` 且 worktree 已清理。
- 将 `scripts/smoke-runner.ts` 接入 `.github/workflows/ci.yml`。

## 3. 验收标准

1. `cargo test --workspace` 通过（含跨语言 `fixtures/ws-messages.json` 双向测试、临时 git 仓库 Worktree/Diff/Squash/冲突集成测试、spool 续传单测）。
2. `cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo fmt --all -- --check` 通过。
3. `bun run scripts/smoke-runner.ts` 在本地与 CI 稳定一次跑通。
4. `bun run check` 全绿。
