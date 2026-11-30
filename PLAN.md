# Kipivo 总规划与顺序执行路线图

> **单一事实来源分工**：
>
> - **当前实时架构、数据模型、状态机与通信协议**：以 [ARCHITECTURE.md](ARCHITECTURE.md) 为准。
> - **工程约束、依赖边界与本机安全红线**：以 [AGENTS.md](AGENTS.md) 为准。
> - **设计系统与视觉规范**：以 [DESIGN.md](DESIGN.md) 为准。
> - **本文件（`PLAN.md`）**：维护项目当前进度、已归档里程碑清单，以及**严格按依赖顺序排列的后续施工任务书索引**（可直接按顺序交由 Codex / 工程师逐个执行）。

---

## 1. 当前状态总览

- **已完成并合入 `main`**：`M0 – M17C` + 桌面端原生本地仓库绑定（完整 Proof-of-Work 闭环、三端统一登录与 Console 4-Tab 重构、本机 `kipivod` 脱敏滚动日志与 `kipivo doctor`、无变更 Run 自动完成 `completed`、保留本地分支 `keep_branch`、隐藏 Checkpoint 隔离恢复、非阻塞 Subagents、Diff 行级批注、三种合并策略与一键解冲突、原始终端日志与分阶段耗时、视觉前后对比、只读 AI 预审、Memory/Skill 建议及 Desktop 原生选择目录绑定本机仓库）。
- **下一步执行策略**：
  1. 先推进 **Wave 2B（`M17D → M17E`）** 补齐运行中人机交互（三档流、Permission Diff / Question / Plan + 拒绝附言、`Steer/Queue`、终端 Agent Hooks `Away` 模式与锁屏快捷审批），并配合 [plans/release-beta.md](plans/release-beta.md)（R1–R4）开展线上真机 Dogfooding；
  2. 再按顺序推进 **Wave 3 → Wave 5（`M18 – M24`）**（每个里程碑均自包含、无前置依赖倒置、与当前 Schema/枚举/环境变量严格对齐，且验收门禁均包含 `bun run check` 全绿）。

---

## 2. 后续里程碑顺序执行清单（R1–R4 · M17D – M24）

> 每个任务书执行完毕并确认 `bun run check` 全绿合入 `main` 后，再启动下一个。涉及状态机或 Runner WS 协议变更的里程碑（标有 `*`），必须先同步更新 [ARCHITECTURE.md](ARCHITECTURE.md) 与 `packages/protocol/fixtures/ws-messages.json`。

### 当前闸门：真机实测与公开 Beta 发布

| 序号 | 阶段      | 任务书                                         | 核心交付                                                            |
| :--: | :-------- | :--------------------------------------------- | :------------------------------------------------------------------ |
| 闸门 | **R1–R4** | [plans/release-beta.md](plans/release-beta.md) | 线上真机全链路验收、1 周 Dogfooding、压测与安全复核、公开 Beta 分发 |

### Wave 2B：运行中人机交互与终端 Hooks

| 序号 | 里程碑       | 任务书                                                                                   | 核心交付                                                                                                                                                                    |
| :--: | :----------- | :--------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1   | **M17D** `*` | [plans/m17d-interactive-runs-steer-flows.md](plans/m17d-interactive-runs-steer-flows.md) | 三档派活流（`Run / Analyze / Wait for Go`）+ 三类交互卡（Permission Diff / Question / Plan + 拒绝附言）+ `Steer/Queue` + 撞额度等 Reset + Desktop 打开 Worktree + BYOK 预设 |
|  2   | **M17E** `*` | [plans/m17e-terminal-hooks-away-mode.md](plans/m17e-terminal-hooks-away-mode.md)         | 终端 Agent Hooks（`Away` 离开模式、终端与手机抢答同步、绝不上报输出）+ 锁屏快捷审批 + 桌面审批快捷键/跳回终端 + 多账号探测与本地仓库扫描                                    |

### Wave 3：开放自动化、移动体验与日常生产力

| 序号 | 里程碑   | 任务书                                                                           | 核心交付                                                                                                                                                       |
| :--: | :------- | :------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  3   | **M18**  | [plans/m18-webhooks-mcp-server.md](plans/m18-webhooks-mcp-server.md)             | 入站事件 Webhooks（GitHub / Sentry / Generic，`dispatch_source: 'webhook'`）+ 反向 MCP Server（OAuth 2.1）                                                     |
|  4   | **M19A** | [plans/m19a-voice-files-library.md](plans/m19a-voice-files-library.md)           | Mobile 语音派活（`/api/transcribe`）+ 全端独立文件库（`files.list` / `files.delete` + `/console/workspaces/$workspaceId/files` + 接通 Mobile Discover 入口）   |
|  5   | **M19B** | [plans/m19b-im-channels-matrix.md](plans/m19b-im-channels-matrix.md)             | `channels/` 多 provider 注册表重构 + 扩展 `channel_provider` 接入 Slack / Discord / 飞书                                                                       |
|  6   | **M20**  | [plans/m20-productivity-search-inbox.md](plans/m20-productivity-search-inbox.md) | PostgreSQL 全文搜索、站内通知中心与免打扰、Bot 模板导入导出、Routines `only_notify_on_change`、`/` 快捷指令、Workspace 导出与 `KIPIVO_CREDENTIALS_SECRET` 轮换 |

### Wave 4：多人团队、企业安全与商业化运维（按需推进）

| 序号 | 里程碑       | 任务书                                                                                         | 核心交付                                                                                                                      |
| :--: | :----------- | :--------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
|  7   | **M21A**     | [plans/m21a-team-workspaces-rbac.md](plans/m21a-team-workspaces-rbac.md)                       | 解除 `workspaces.owner_id` 唯一约束、多 Workspace 创建、多人邀请与 `owner / maintainer / member` RBAC 全站权限收口            |
|  8   | **M21B** `*` | [plans/m21b-enterprise-auth-smart-approvals.md](plans/m21b-enterprise-auth-smart-approvals.md) | Passkey / 2FA / 可选 Turnstile + 敏感路径分级审批 + `auto` 审核评估器 + 可选 1Password SecretProvider + Prometheus `/metrics` |
|  9   | **M22**      | [plans/m22-cloud-sandbox-billing.md](plans/m22-cloud-sandbox-billing.md)                       | 弹性云端 Sandbox 适配器 + 订阅套餐配额 + 分项 Token/资源计价与 Stripe 闭环（自托管零依赖旁路）                                |
|  10  | **M23**      | [plans/m23-ops-console-observability.md](plans/m23-ops-console-observability.md)               | 用户侧全维用量大盘与 80%/100% 预警 + `KIPIVO_OPS_ADMIN_EMAILS` 受控 `/ops` 运维台 + `evlog` / 可选 PostHog / SLO 告警         |

### Wave 5：端侧原生亮点与外部生态

| 序号 | 里程碑      | 任务书                                                                                                       | 核心交付                                                                                                                                  |
| :--: | :---------- | :----------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
|  11  | **M24** `*` | [plans/m24-native-highlights-heterogeneous-runners.md](plans/m24-native-highlights-heterogeneous-runners.md) | Desktop Spotlight 悬浮派活与 Prompt Links + Mobile 进度通知/Share Sheet/离线草稿 + Runner 标签路由 + Issue 双向同步 + 精选 Connector 目录 |

### 远期 RFC / Backlog（非固定排期）

- [plans/backlog-rfcs.md](plans/backlog-rfcs.md)：多 Bot 群聊（独立 `group_messages` 方案）、Bot Pages（需独立隔离域名）与 Guest Links、iOS Live Activities、远程 PR/MR 交付（GitHub App 短期签发），以及为何不做 `project_repos` 改表而采用 Subagents 跨仓协作的架构说明。

---

## 3. 已完成历史里程碑档案（M0 – M17C）

> 以下阶段均已验收合入 `main`，保留原任务书作为实现脉络与历史决策参考。具体当前实现细节请始终以代码与 [ARCHITECTURE.md](ARCHITECTURE.md) 为准。

### 阶段一：Proof-of-Work 核心闭环（M0 – M5）

- [M0：仓库基座、工具链、CI 与规范文档](plans/m0-foundation.md)
- [M1：共享契约与 `apps/api` 控制面核心](plans/m1-api-protocol.md)
- [M2：Rust 本机引擎 `kipivod` 与 CLI](plans/m2-rust-runner.md)
- [M3：前端共享 SDK、i18n、UI、工作台区块](plans/m3-frontend-shared.md)
- [M4：`apps/web`、黄金 E2E 与 `apps/desktop`](plans/m4-web-desktop-e2e.md)
- [M5：`apps/mobile`（Expo）与推送](plans/m5-mobile-push.md)

### 阶段二：常驻 AI 队友、云端 Sandbox、合规与生产就绪（M6 – M16）

- [M6：ACP 多 Agent 协议、流式时间线、Diff 审核升级与控制面清债](plans/m6-acp-streaming-diff.md)
- [M7：Bot 持续对话、Pi `BotRuntime` 与非阻塞审批策略](plans/m7-bots-approvals.md)
- [M8：Routines 定时任务、Space 隔离 Memory 与暂缓扩展的 IM 渠道](plans/m8-routines-memory-im.md)
- [M9：云端持久 Sandbox Computer 与浏览器人工接管](plans/m9-sandbox-computer.md)
- [M10：`packages/i18n` 迁移至 `@inlang/paraglide-js`](plans/m10-i18n-paraglide.md)
- [M11：文件附件、大产物对象存储与 Runner 安全拉取](plans/m11-files-storage.md)
- [M12：MCP、外部连接器与 Skills 生态](plans/m12-mcp-connectors-skills.md)
- [M13：BYOK 模型密钥管理、设置中心与费用/循环熔断](plans/m13-byok-settings-limits.md)
- [M14：设计系统 (`DESIGN.md`)、UI 视觉精修与生产分发](plans/m14-design-system-release.md)
- [M15：体验打磨与高杠杆扩展（Markdown、双栏 Diff、外部 Skill 导入、Mobile 流畅度与 CLI 分发）](plans/m15-polish-extensions.md)
- [M16：公网防护加固、账号自助管理、公开合规页与 Web SSR SEO](plans/m16-account-security-compliance.md)

### Wave 1：Console 命名规范、三端布局定型与 Beta 排障基座（M16A – M16C）

- [M16A：全仓 `workbench` → `console` 重命名与 `/console` 路径规范化](plans/m16a-console-rename.md)
- [M16B：三端工作台布局与信息架构重构（Web/Desktop 左侧栏 + Mobile 原生 4-Tab）](plans/m16b-layout-redesign.md)
- [M16C：本机 `kipivod` 滚动日志与 `kipivo doctor / logs` 诊断命令](plans/m16c-runner-diagnostics.md)

### Wave 2A：核心 Proof-of-Work 本地交付、批注协作与证据链（M17A – M17C）

- [M17A：灵活本地交付（无变更自动完成 / 保留本地分支）、Checkpoint 隔离恢复与时间线精修](plans/m17a-checkpoints-branch-delivery.md)
- [M17B：非阻塞多 Subagent、Diff 行级批注打回与 AI 一键解冲突](plans/m17b-subagents-review-loop.md)
- [M17C：原始终端输出直看、步骤耗时分析、视觉预览对比与预审闭环](plans/m17c-raw-logs-timings-preview.md)

---

## 4. 部署与真机参考文档

- 自托管与桌面签名发布：[infra/selfhost/README.md](infra/selfhost/README.md)
- Railway 生产环境部署：[infra/railway/README.md](infra/railway/README.md)
- Mobile 真机开发与验收：[apps/mobile/README.md](apps/mobile/README.md)
