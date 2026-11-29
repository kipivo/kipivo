# M25：端侧原生亮点、异构多仓调度与外部生态

> 前置条件：M24 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全与边界红线**：
>
> - `packages/blocks` 继续严禁直接引入 Tauri / Expo / React Native API，所有桌面/移动端原生能力必须通过 `HostProvider` 或宿主应用层封装。
> - 多仓库项目仍遵守每仓库独立的 `local_path` 本机解析与 `repo_url` 校验，绝不通过 WS 下发本机路径。
> - Prompt Links 与 Share Sheet 仅允许预填输入草稿，**绝不自动静默触发执行或合并**，防止恶意链接诱导执行（Prompt Injection / CSRF）。
> - 修改 Drizzle schema 后统一用 `bun --filter @kipivo/api db:generate` 生成迁移，不手写迁移快照。

## 1. 目标

打磨 Desktop 与 Mobile 真正的原生级差异化体验，补齐多机异构调度、多仓库联合任务、多 Git 托管平台与 Issue 双向同步生态。

## 2. 交付清单（施工级明细）

### 2.1 Desktop 悬浮快捷派活框与 Prompt Links（`apps/desktop` + `apps/web` + `packages/blocks`）

- **Spotlight 式悬浮派活框（Tauri 2）**：
  - 在 `apps/desktop/src-tauri` 注册独立无边框悬浮窗口 + 可配置全局快捷键（默认 `Cmd/Ctrl + Shift + K`）随时呼出；
  - 支持一键附带当前系统剪贴板文本/报错堆栈或截屏图片直接派活给指定项目或 Bot；
  - 系统托盘菜单直接展示待审批 Run 列表（含检查徽章状态）并支持快速跳转或二次确认批准。
- **Prompt Links（参考 T3 Code）**：
  - 支持 `kipivo://prompt?project=<slug>&text=<encoded>`（Desktop）与 `https://<host>/dispatch?project=<slug>&text=<encoded>`（Web）；
  - 打开后自动定位项目并**预填**到派活框等待用户确认发送（绝不自动提交），方便嵌入团队 Runbook、PR 模板与监控告警。

### 2.2 Mobile 原生亮点（Android 优先，iOS 跟进）（`apps/mobile` + `apps/api`）

- **实时进度通知（Android Ongoing Notification & iOS Live Activities / 灵动岛）**：
  - Run 状态在 `queued → running → awaiting_review` 演进时，Android 通过原生持久进度通知栏实时刷新阶段与耗时；iOS 预留 ActivityKit Live Activities 适配层（Expo Config Plugin），锁屏直接看进度。
- **系统分享面板（Share Sheet）**：
  - 接入 Android Intent Filter（`ACTION_SEND` 文本/图片）与 iOS Share Extension：在浏览器、GitHub App、Slack 或相册里看到报错截图、Issue 链接，直接「分享到 Kipivo」一键带入派活页草稿。
- **弱网 / 离线草稿与缓存 Diff**：
  - 使用本地持久化存储缓存最近查看的任务详情与 Diff Artifact，弱网或地铁离线时可正常浏览并撰写任务草稿/打回反馈；网络恢复后提示一键同步提交。

### 2.3 Runner 标签异构路由与多仓库联合项目（`packages/protocol` + `apps/api` + `crates/runner` + `crates/cli` + `packages/blocks`）

- **Runner 标签与异构路由（Runner Labels）**：
  - `runners` 新增 `labels: text[]`（如 `['macos-ios', 'gpu', 'home-mac']`），通过 `kipivo daemon --label macos-ios` 或本机配置文件上报至 `hello.capabilities.labels`（同步更新 `fixtures/ws-messages.json`）；
  - `projects` / `bots` / `tasks` 支持指定 `required_labels: text[]`，控制面派发时仅匹配包含全部所需标签的在线 Runner。
- **多仓库联合项目（Multi-Repo Projects，参考 T3 Code）**：
  - 新增 `project_repos` 关联表（兼容现有单仓 `projects`，每条记录对应一个 `repo_url` + `default_branch` + `alias`）；
  - 一次多仓 Task 可在多个绑定仓库的独立 Worktree 中协同生成改动，时间线与 `DiffReviewPane` 按仓库分组展示 Diff 与各自 `.kipivo.toml` 检查结果，并按仓库分别校验 `head_sha` 合并或提交 PR。

### 2.4 多代码托管平台、Issue 双向同步与精选 Connector 目录（`apps/api` + `packages/blocks`）

- **多代码托管平台交付（参考 T3 Code）**：
  - 在 `apps/api/src/integrations/vcs/` 抽象统一 `VcsProvider` 接口，在现有 GitHub 之外扩展 **GitLab MR**、**Bitbucket PR** 与自托管 **Forgejo / Gitea** 适配器（统一走 `integrationFetch` 抗 SSRF）。
- **Issue 追踪器双向同步（GitHub Issues / Linear / Jira）**：
  - 新增 `issue_links` 表（`id, workspace_id, project_id, provider ('github' | 'linear' | 'jira'), external_id, external_url, task_id, sync_status, updated_at`）；
  - 给外部 Issue 打上约定标签（如 `kipivo`）经 M18 Webhook 自动建 Task 派活；Run 进入 `awaiting_review` 自动回评摘要与 PR/Guest 链接；合并后按配置自动更新状态或关单（幂等防循环触发）。
- **精选 Connector / Skill 一键目录**：
  - 在 Settings / Integrations 内置精选模板目录（Sentry、Linear、Notion、GitHub、只读 Postgres MCP 等），提供表单引导与最小必填字段配置（参考 Rakazo 的单层 Advanced 折叠规范），大幅降低首次接入成本。

### 2.5 周边独立生态（不进主 Monorepo）

- **轻量 IDE 扩展（VS Code / Cursor / Zed）**：单独建立 `kipivo/kipivo-ide` 独立仓库，复用 `@kipivo/protocol` 与 `/rpc` + SSE，提供侧边栏 Run 状态、一键打开本机 `~/.kipivo/worktrees/...` 目录、以及将选中代码/终端报错通过 `kipivo://prompt` 派给 Kipivo Bot（避免 IDE 扩展构建链污染主仓）。

## 3. 验收标准

1. `packages/protocol` 与 `crates/runner` 的 `fixtures/ws-messages.json` 双向契约测试覆盖 `capabilities.labels`。
2. `apps/api` 单测覆盖：
   - Runner 标签匹配调度（缺少必需标签的在线 Runner 不会被派发）；
   - 多仓库项目按仓独立校验 `head_sha` 与各自检查结果；
   - GitLab / Bitbucket / Forgejo `VcsProvider` mock 适配与 SSRF 拦截；
   - Issue 双向同步（标签触发建单 → 回评摘要 → 合并关单，且对自身回评事件幂等不产生死循环）；
   - Prompt Link 参数校验与仅预填不自动执行验证。
3. `apps/desktop`：`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
4. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor`、离线草稿队列单测与 Android Metro 导出通过。
5. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
