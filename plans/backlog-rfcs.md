# 远期 RFC / Backlog（按真实用户需求评估后立项）

> 本清单收录已评估但**暂不纳入固定顺序里程碑**的扩展构想。原因包括：安全隔离成本高、对现有核心表有侵入性改造，或强依赖特定平台/团队场景。
> **原则**：不主动排期施工；待公开 Beta 与核心里程碑收集到明确真实需求后，再从本清单挑出单个 RFC 转为正式里程碑并先更新 [ARCHITECTURE.md](../ARCHITECTURE.md)。

---

## RFC-1：多 Bot 群聊协作（Group Chats & `@mention`）

- **背景**：允许在一个群组中 `@` 多个不同专长的 Bot 并行分工协作（如架构 Bot + 前端 Bot + 测试 Bot）。
- **暂缓原因与落地前置条件**：
  - 当前 `apps/api/src/db/schema/bots.ts` 中 `messages.botId` 为 `NOT NULL` 且全链路索引与 SSE 主题围绕单 Bot 对话构建；
  - 立项时**不应**破坏 `messages.botId NOT NULL` 混装群消息，建议采用独立 `bot_groups` + `bot_group_members` + `group_messages` 表与独立 SSE 主题 `group:<id>`；
  - 严格隔离各 Bot 的私有 `memories`（`scope = 'bot'`），群聊中仅注入该 Space 共享记忆与群内显式上下文，并严格继承各 Bot 既有审批规则。

## RFC-2：Bot Pages（可分享交互看板）与 Guest Links（只读访客分享）

- **背景**：
  - **Bot Pages**：Bot 生成 Markdown 报告或交互式 HTML 看板（`pages` 表）；
  - **Guest Links**：生成带过期时间、可吊销的 `/share/$token` 只读链接，将脱敏后的 Run Diff/检查报告或 Bot Page 发给无账号同事/客户审阅。
- **暂缓原因与落地前置条件**：
  - **安全隔离硬门槛**：`html_sandbox` 类型的用户/Bot 生成内容如果托管在主站同源域名下，即使使用 `iframe sandbox`（禁 `allow-same-origin`），仍存在钓鱼托管牵连主域名信誉与顶级导航风险。
  - 若立项，**纯 Markdown 报告 + Run 只读 Guest Link** 可优先独立上线；涉及可执行 HTML/JS 的 `html_sandbox` 必须部署独立无 Cookie 隔离域名（如 `*.kipivo-pages.example`）与严格 CSP。

## RFC-3：iOS Live Activities（灵动岛 / 锁屏实时进度）

- **背景**：通过 Expo Config Plugin + Swift ActivityKit Extension 在 iOS 锁屏与灵动岛实时展示 Run 执行阶段与耗时。
- **暂缓原因**：需要维护独立 iOS Widget Extension Target、APNs Activity Push Token 生命周期及 Apple Developer 签名配置，建议在 iOS TestFlight 稳定且真实 iOS 重度用户占比足够高后再立项。

## RFC-4：跨仓库联合变更（为什么不做 `project_repos` 改表）

- **架构结论**：不建议在单 `Project` / 单 `Run` 下强行引入 `project_repos` 多仓结构，因为这会穿透破坏整个系统最简洁的不变量（`1 Project = 1 Repo`、`1 Run = 1 Worktree + 1 base_sha + 1 head_sha`）。
- **推荐替代方案**：直接使用 **M17B 的非阻塞 Subagents**，由主 Bot 对话并行向 Workspace 下的多个单仓 Project 派发子 Run，分别走各自的 `.kipivo.toml` 检查、Diff 审核与本地合并/保留分支，并在父对话统一汇总状态。

## RFC-5：远程代码托管 PR / MR 交付（GitHub PR / GitLab MR / Bitbucket / Forgejo）

- **背景**：在默认「合并到本地」与「保留本地分支（`keep_branch`）」之外，面向团队保护分支或云端 Sandbox 容器场景，支持由 Runner 推送分支到远端并自动创建 PR/MR。
- **暂缓原因与落地前置条件**：
  - 本机 Worktree 隔离 + 保留本地分支已完全覆盖个人与多数日常开发流，无需提前引入 GitHub App 安装绑定、`pushing` / `pr_opened` 状态机与推送换票复杂度；
  - 未来如面向团队保护分支或托管云 Sandbox 正式立项，需采用 **GitHub App installation 单仓短期签发**（1 小时、`contents: write` 经 `POST /api/runner/runs/:runId/git-credential` 换取，仅在内存 `GIT_ASKPASS` 使用，绝不通过 WS 下发凭证，绝不向 Runner 暴露长效 MCP Bearer token），并按需扩展 `VcsProvider`（GitLab / Bitbucket / Forgejo）。
