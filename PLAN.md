# Kipivo 总规划与顺序执行路线图

> **单一事实来源分工**：
>
> - **当前实时架构、数据模型、状态机与通信协议**：以 [ARCHITECTURE.md](ARCHITECTURE.md) 为准。
> - **工程约束、依赖边界与本机安全红线**：以 [AGENTS.md](AGENTS.md) 为准。
> - **设计系统与视觉规范**：以 [DESIGN.md](DESIGN.md) 为准。
> - **本文件（`PLAN.md`）**：维护项目当前进度、已归档里程碑清单，以及**严格按依赖顺序排列的后续施工任务书索引**（可直接按顺序交由 Codex / 工程师逐个执行）。

---

## 1. 当前状态总览

- **已完成并合入 `main`**：`M0 – M24`（完整 Proof-of-Work 闭环、三端统一登录与 Console 4-Tab 重构、本机 `kipivod` 脱敏滚动日志与 `kipivo doctor`、桌面端原生本地仓库绑定、无变更自动完成 `completed`、保留本地分支 `keep_branch`、隐藏 Checkpoint 隔离恢复、非阻塞 Subagents、Diff 行级批注、三种合并策略与一键解冲突、原始终端日志与分阶段耗时、视觉前后对比、只读 AI 预审、Memory/Skill 建议、三档派活流、运行中三类交互审批与拒绝附言、`Steer`/`Queue`、终端 Agent Hooks `Away` 模式与锁屏快捷审批；Wave 3 的入站签名 Webhooks、OAuth 2.1 反向 MCP Server、Mobile 语音派活、全端文件库 `/files`、多 IM 渠道注册表与隔离问答、全文搜索、通知中心与免打扰、Bot 模板、静默 Routine、`/` 快捷指令、授权工作区导出与主密钥轮换；Wave 4 的多人团队空间与 RBAC、Passkey/2FA 与敏感路径/`auto` 智能审批、Prometheus `/metrics`、弹性云端 Fly Sandbox 与 Stripe/Credits 计费闭环、用户侧全维用量大盘与 80%/100% 预警、受控 `/ops` 内部运维台及 `evlog`/可选 PostHog/SLO 可观测性；以及 Wave 5 的 Desktop 悬浮派活框与托盘待审入口、Prompt Links（含 8 KiB 超限私密短链接）、Mobile 持久进度通知/Share Sheet/离线草稿与 Diff 缓存、Runner 标签异构调度、Issue 双向同步与精选 Connector 目录）。
- **下一步执行策略**：
  1. 执行 **Wave 6（`M25`）**：发布级 UI/UX 重塑（纯 Apache-2.0，基于现有 `shadcn + @base-ui/react + Tailwind v4` + 轻量 `motion`，重定 `DESIGN.md` 与四大门面）；
  2. 完成 [plans/release-beta.md](plans/release-beta.md)（R1–R4）最终真机验收、性能压测与公开 Beta 分发。

---

## 2. 后续里程碑顺序执行清单（M25 · R1–R4）

> 每个任务书执行完毕并确认 `bun run check` 全绿合入 `main` 后，再启动下一个。涉及状态机或 Runner WS 协议变更的里程碑（标有 `*`），必须先同步更新 [ARCHITECTURE.md](ARCHITECTURE.md) 与 `packages/protocol/fixtures/ws-messages.json`。

### Wave 6：发布级 UI/UX 重塑（对外发布前置）

| 序号 | 里程碑  | 任务书                                                               | 核心交付                                                                                                                                            |
| :--: | :------ | :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1   | **M25** | [plans/m25-release-ui-overhaul.md](plans/m25-release-ui-overhaul.md) | 升级 `DESIGN.md` 与 `theme.css` Token + 轻量 `motion` 底座 + 官网/登录门面 + Console/Agent 视图与 Diff 审核台 + Settings 分栏重构 + Mobile 视觉对齐 |

### 发布闸门：真机实测与公开 Beta 发布

| 序号 | 阶段      | 任务书                                         | 核心交付                                                            |
| :--: | :-------- | :--------------------------------------------- | :------------------------------------------------------------------ |
| 闸门 | **R1–R4** | [plans/release-beta.md](plans/release-beta.md) | 线上真机全链路验收、1 周 Dogfooding、压测与安全复核、公开 Beta 分发 |

### 远期 RFC / Backlog（非固定排期）

- [plans/backlog-rfcs.md](plans/backlog-rfcs.md)：多 Bot 群聊（独立 `group_messages` 方案）、Bot Pages（需独立隔离域名）与 Guest Links、iOS Live Activities、远程 PR/MR 交付（GitHub App 短期签发），以及为何不做 `project_repos` 改表而采用 Subagents 跨仓协作的架构说明。

---

## 3. 已完成历史里程碑档案（M0 – M24）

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

### Wave 2：核心 Proof-of-Work 本地交付、批注协作、运行中人机交互与终端 Hooks（M17A – M17E）

- [M17A：灵活本地交付（无变更自动完成 / 保留本地分支）、Checkpoint 隔离恢复与时间线精修](plans/m17a-checkpoints-branch-delivery.md)
- [M17B：非阻塞多 Subagent、Diff 行级批注打回与 AI 一键解冲突](plans/m17b-subagents-review-loop.md)
- [M17C：原始终端输出直看、步骤耗时分析、视觉预览对比与预审闭环](plans/m17c-raw-logs-timings-preview.md)
- [M17D：三档派活执行流、三类运行中交互卡片（含拒绝附言）与实时 `Steer / Queue`](plans/m17d-interactive-runs-steer-flows.md)
- [M17E：终端 Agent Hooks（`Away` 离开模式）、锁屏快捷审批与多账号目录探测](plans/m17e-terminal-hooks-away-mode.md)

### Wave 3：开放自动化、移动体验与日常生产力（M18 – M20）

- [M18：事件驱动 Webhooks 与反向 MCP Server（OAuth 2.1）](plans/m18-webhooks-mcp-server.md)
- [M19A：Mobile 语音派活与独立文件库 (`/files`)](plans/m19a-voice-files-library.md)
- [M19B：多 IM 渠道架构重构与 Slack / Discord / 飞书接入](plans/m19b-im-channels-matrix.md)
- [M20：日常生产力收口（全文搜索、通知中心、Bot 模板、Routines 进阶、快捷指令与备份导出）](plans/m20-productivity-search-inbox.md)

### Wave 4：多人团队、企业安全、商业化计费与运维可观测性（M21A – M23）

- [M21A：多人团队空间与全站 RBAC（`owner / maintainer / member`）](plans/m21a-team-workspaces-rbac.md)
- [M21B：企业级认证（Passkey / 2FA / Turnstile）、敏感路径与 `auto` 审批及 Prometheus `/metrics`](plans/m21b-enterprise-auth-smart-approvals.md)
- [M22：弹性云端 Fly Sandbox 适配器与 Stripe / Credits 计费闭环](plans/m22-cloud-sandbox-billing.md)
- [M23：用户侧全维用量大盘与预警、受控 `/ops` 运维台与 `evlog` / PostHog / SLO 可观测性](plans/m23-ops-console-observability.md)

### Wave 5：端侧原生亮点、Runner 标签路由与外部生态（M24）

- [M24：Desktop 悬浮派活框与 Prompt Links（含 8 KiB 私密短链接）、Mobile 持久进度/Share Sheet/离线草稿、Runner 标签异构调度与 Issue 双向同步](plans/m24-native-highlights-heterogeneous-runners.md)

---

## 4. 部署与真机参考文档

- 自托管与桌面签名发布：[infra/selfhost/README.md](infra/selfhost/README.md)
- Railway 生产环境部署：[infra/railway/README.md](infra/railway/README.md)
- Mobile 真机开发与验收：[apps/mobile/README.md](apps/mobile/README.md)
