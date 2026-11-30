# M24：端侧原生亮点、Runner 标签异构调度与外部生态

> **执行顺序**：Wave 5 · 第 1 个（紧接 M23 之后，也可在 M20 完成后独立提前执行）。
> **前置条件**：M17B、M18、M20 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与架构红线**：
>
> - `packages/blocks` 继续严禁直接引入 Tauri / Expo / React Native API，所有桌面/移动端原生能力必须通过 `HostProvider` 或宿主应用层封装。
> - **保持 `1 Project = 1 Repo`、`1 Run = 1 Worktree + 1 headSha` 的核心不变量**：本里程碑**不做**破坏核心模型的 `project_repos` 多仓改表，跨仓库协同统一由 M17B 的 Subagents 并行派生多个单仓子 Run 实现。
> - Prompt Links 与 Share Sheet 仅允许预填输入草稿，**绝不自动静默触发执行或合并**，防止恶意链接诱导执行（Prompt Injection / CSRF）。
> - 修改 Runner WS 协议字段（`capabilities.labels`）前先更新 [ARCHITECTURE.md](../ARCHITECTURE.md)，同步更新 `packages/protocol/fixtures/ws-messages.json` 并通过 TS（Zod）+ Rust（serde）双向契约测试。

## 1. 目标

打磨 Desktop 与 Mobile 真正的原生级差异化体验，补齐多机异构标签调度、多代码托管平台交付、Issue 双向同步与精选 Connector 一键接入目录。

## 2. 交付清单（施工级明细）

### 2.1 Desktop 悬浮快捷派活框与 Prompt Links（`apps/desktop` + `apps/web` + `packages/blocks`）

- **Spotlight 式悬浮派活框（Tauri 2）**：
  - 在 `apps/desktop/src-tauri` 注册独立无边框悬浮窗口 + 可配置全局快捷键（默认 `Cmd/Ctrl + Shift + K`）随时呼出；
  - 支持一键附带系统剪贴板文本/报错堆栈或截屏图片直接派活给指定项目或 Bot；
  - 系统托盘菜单直接展示待审批 Run 列表（含检查徽章状态）并支持快速跳转。
- **Prompt Links**：
  - 支持 `kipivo://prompt?project=<slug-or-id>&text=<encoded>`（Desktop）与 `https://<host>/dispatch?project=<slug-or-id>&text=<encoded>`（Web）；
  - 打开后自动定位目标项目并**仅预填**到派活框等待用户手动确认发送（绝不自动提交），方便嵌入团队 Runbook、PR 模板与监控告警。

### 2.2 Mobile 原生体验增强（Android 优先，iOS 渐进）（`apps/mobile` + `apps/api`）

- **Android 实时进度持久通知（Ongoing Notification）**：
  - Run 在 `queued → running → awaiting_review` 演进时，通过原生持久进度通知栏展示当前阶段与耗时，到达待审核后一键直达 Diff 审核页（iOS Live Activities 归入 [backlog-rfcs.md](backlog-rfcs.md) 按需推进）。
- **系统分享面板（Share Sheet）**：
  - 接入 Android Intent Filter（`ACTION_SEND` 文本/图片，iOS 同步预留 Share Extension 配置）：在浏览器、GitHub App、Slack 或相册中看到报错截图或链接，直接「分享到 Kipivo」一键预填进 `/dispatch` 草稿（绝不静默提交）。
- **弱网 / 离线草稿与缓存 Diff**：
  - 本地持久化缓存最近查看的任务详情与 Diff Artifact，弱网或地铁离线时可继续阅读并撰写派活草稿/打回反馈；网络恢复后提示一键同步提交。

### 2.3 Runner 标签与异构路由（`packages/protocol` + `apps/api` + `crates/runner` + `crates/cli` + `packages/blocks`）

- **协议与 Schema（`db:generate`）**：
  - `runners` 新增 `labels: text[]`（默认 `'{}'`）；`projects` / `bots` / `tasks` 新增可选 `required_labels: text[]`；
  - `crates/cli` 支持 `kipivo daemon --label macos-ios --label gpu` 或从本机配置文件读取标签，在 `hello.capabilities.labels` 上报（校验长度与合法字符集，同步更新 `fixtures/ws-messages.json`）；
  - 控制面派发调度器校验在线 Runner 的 `labels` 包含任务/项目/Bot 所需的全部 `required_labels`（`required_labels <@ runner.labels`）才允许领单。

### 2.4 多代码托管平台、Issue 双向同步与精选 Connector 目录（`apps/api` + `packages/blocks`）

- **多代码托管平台交付**：
  - 在 `apps/api/src/integrations/vcs/` 抽象统一 `VcsProvider` 接口，在现有 GitHub PR（M17A）之外扩展 **GitLab MR**、**Bitbucket PR** 与自托管 **Forgejo / Gitea** 适配器（全部走 `integrationFetch` 抗 SSRF）。
- **Issue 追踪器双向同步（GitHub Issues / Linear / Jira）**：
  - 新增 `issue_links` 表：`id, workspace_id, project_id, provider ('github' | 'linear' | 'jira'), external_id, external_url, task_id, sync_status, updated_at`；
  - 外部 Issue 打上约定标签（如 `kipivo`）经 M18 Webhook 自动建 Task 派活；Run 进入 `awaiting_review` 自动回评摘要与 PR 链接；合并后按配置更新状态或关单（按自身标记/事件 ID 幂等，严防死循环触发）。
- **精选 Connector / Skill 一键目录**：
  - 在 Settings / Integrations 内置精选模板目录（Sentry、Linear、Notion、GitHub、只读 Postgres MCP 等），提供表单引导与最小必填字段配置，降低首次接入成本。

### 2.5 周边独立生态约定（不进主 Monorepo）

- 轻量 IDE 扩展（VS Code / Cursor / Zed）维护在独立仓库 `kipivo/kipivo-ide`，复用 `@kipivo/protocol`、`/rpc` + SSE 与 `kipivo://prompt`，不污染主仓构建链。

## 3. 验收标准

1. `ARCHITECTURE.md` 已同步更新 `hello.capabilities.labels` 协议字段。
2. `packages/protocol` 与 `crates/runner` 的 `fixtures/ws-messages.json` 双向契约测试覆盖 `capabilities.labels`。
3. `apps/api` 单测覆盖：
   - Runner 标签匹配调度（缺少必需标签的在线 Runner 不会被派发，空标签要求保持原行为）；
   - GitLab / Bitbucket / Forgejo `VcsProvider` mock 适配与 SSRF 拦截；
   - Issue 双向同步（标签建单 → 回评摘要 → 合并关单，对自身回评事件幂等不循环）；
   - Prompt Link 参数校验（非法/跨空间 project 拒绝，绝不自动提交）。
4. `apps/desktop`：`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
5. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor`、离线草稿队列单测与 Android Metro 导出通过。
6. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
