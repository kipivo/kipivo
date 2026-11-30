# M16B：三端工作台布局与信息架构重构（Web/Desktop 左侧栏 + Mobile 原生 4-Tab）

> **执行顺序**：Wave 1 · 第 2 个（紧接 M16A 之后）。
> **前置条件**：M16A 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 和 [DESIGN.md](../DESIGN.md)。
>
> **范围与边界红线**：
>
> - 本里程碑聚焦**前端信息架构、导航与视觉布局重构**，不改数据库 Schema；仅允许补 1 个只读聚合查询 RPC（`routines.listWorkspace`）支撑 Mobile 定时任务 Tab，严禁破坏既有 API 契约。
> - 现有 Web/Desktop 路由路径（`/console/workspaces/$workspaceId/...`）保持 100% 兼容，Web 与 Desktop 的 `(console)` 路由文件保持一一对应。
> - `packages/blocks` 继续通过 `HostProvider`（`packages/blocks/src/host.tsx`）获得平台能力（如 Desktop macOS Overlay Titlebar 留白），**严禁写 `if (isDesktop)` 硬编码**。
> - `apps/mobile` 严禁引用 `@kipivo/ui` / `@kipivo/blocks`；所有图标使用轻量原生方案（`@expo/vector-icons` 或极简内联 SVG），触控目标不小于 `44pt`。
> - 公开页（`/(marketing)`、`/(docs)`）零 `@kipivo/blocks` / `@kipivo/client` 引用红线不变。
> - **暂不挂载未实现的后端入口**：独立「文件库」入口留到 M19A 实现 `files.list` 后再接入，本里程碑不在 Mobile Discover 放置不可用的空入口。

## 1. 目标

告别原型阶段的「Web 顶部横排 Tab + Mobile 首页单页堆叠」，在进入 Beta 真机实测（`release-beta.md`）与 M17+ 能力建设前，将 **Web / Desktop** 升级为现代左侧栏工作台，并将 **Mobile** 升级为 4-Tab 原生信息架构（任务 / 定时任务 / 发现 / 我的）与 OLED 暗色分组卡片体验。

## 2. 交付清单（施工级明细）

### 2.1 只读聚合查询补齐（`packages/protocol` + `apps/api` + `packages/client`）

- 在 `packages/protocol/src/rpc.ts` 的 `routines` 分组新增只读接口：
  - `routines.listWorkspace({ workspaceId })` → 返回当前 Workspace 下全部未删除 `routines`（附带 `botName`）及近期 `routine_report` 消息摘要（按时间倒序，最多 50 条），避免 Mobile `(tabs)/routines.tsx` 对每个 Bot 做 N+1 查询。
- 在 `apps/api/src/rpc/bots.ts` 实现，严格经 `ownedWorkspace` 校验归属；在 `packages/client` 暴露对应 TanStack Query hook（随 `workspace:<id>` SSE 失效）。

### 2.2 Web / Desktop 左侧栏工作台重构（`packages/blocks` + `packages/ui` + `apps/web` + `apps/desktop`）

- **控制台壳层（`packages/blocks/src/console/layout.tsx`）**：
  - 将现有顶部横排导航重构为 **App Shell：左侧固定可折叠 Sidebar（`240px`，桌面宽屏支持折叠为 `56px` 图标模式）+ 主内容区**；`< 1024px` 窄屏自动切换为顶栏汉堡按钮触发的抽屉（Drawer），支持 `Escape` 关闭并归还焦点。
  - **Sidebar 分区结构**：
    1. **顶部**：`Kipivo` 品牌标识 + 当前 Workspace 标识区（注意：当前 `workspaces.ownerId` 为单空间唯一约束，单空间时展示当前空间名；当 `workspaces.list` 返回多个空间时自动渲染下拉切换器，为 M21A 多空间平滑预留）+ 快捷派活 / 命令面板触发按钮（`Cmd/Ctrl + K`）。
    2. **核心工作区**：`Bots`、`Activity（待审批与动态，展示待处理数量徽章）`、`Projects`。
    3. **设备与扩展**：`Runners（附在线设备数量绿点）`、`Integrations（MCP / 渠道）`。
    4. **底部固定区**：`Settings` + 账号摘要 + 外观主题快捷切换 + 退出登录。
  - **Desktop Titlebar 适配**：在 `packages/blocks/src/host.tsx` 的 `HostProvider` 增加可选 `sidebarTopInset?: number`（Desktop macOS 传入红绿灯安全区高度，Web 默认 `0`），零平台条件分支。
- **内容区与证据抽屉协调**：
  - 宽屏（`>= 1280px`）保持「左侧 Sidebar + 主对话/列表 + 右侧 Run/Diff Inspector」流畅联动，避免横向拥挤；
  - 现有 `Alt+M` 聚焦输入框、`Cmd+K` 命令面板及 `tests/e2e/golden.spec.ts` 所有黄金链路保持全绿（如需更新选择器，仅增强语义角色定位，不弱化断言）。

### 2.3 Mobile 原生 4-Tab 信息架构与设备切换胶囊（`apps/mobile`）

- **Expo Router `(tabs)` 分组重构**：
  - 新增 `apps/mobile/src/app/(tabs)/_layout.tsx`，拆分原 `apps/mobile/src/app/index.tsx` 为 4 个独立底栏 Tab（详情页 `/bots/[botId]`、`/projects/[projectId]`、`/tasks/[taskId]`、`/runs/[runId]`、`/dispatch`、`/settings/*` 保留在根 `Stack` 中推入，隐藏底栏）：
    1. **`(tabs)/tasks.tsx`（任务）**：
       - 顶栏左上角放置 **设备 / Runner 切换胶囊**（筛选：`所有设备` / `云电脑` / 指定本机电脑），点击弹出原生 **Bottom Sheet（`选择设备`）**：列出 `所有设备`、`云电脑 (Sandbox)` 与本机在线/离线 Runners，底部附 **`重新检测`**（刷新 `runners` 查询）；
       - 顶栏右上角放 `+` 按钮直达 `/dispatch` 派活 Modal；
       - 主内容区（`FlashList`）：顶部置顶「待审批 Run / 审批卡」，下方为活跃 Bot 对话列表（与设备筛选联动并展示关联设备标签）。
    2. **`(tabs)/routines.tsx`（定时任务）**：
       - 顶部复用左上角设备切换胶囊，使用 `routines.listWorkspace` 数据源；
       - 顶部放 **`任务 | 结果`** 分段切换（`SegmentedControl`）：`任务` 展示各 Bot 下的定时 Routine 定义与启停开关，`结果` 展示近期 `routine_report` 产出与跳转入口；无数据时展示统一居中轻量空状态。
    3. **`(tabs)/discover.tsx`（发现）**：
       - 采用 **Inset Grouped Cards（圆角分组卡片）** 组织已有工作区资产入口：
         - 卡片组 1：`Bot 专家`（`/bots`）、`技能`（Workspace Skills 列表与外部 `SKILL.md` 导入）、`连接器`（MCP & IM 状态概览）；
         - 卡片组 2：`项目`（已绑定仓库列表，点击进 `/projects/[projectId]`）；
         - _（独立「文件库」卡片组留待 M19A 落地 `files.list` 后挂载。）_
    4. **`(tabs)/me.tsx`（我的）**：
       - 分组设置页：
         - **账号与用量头卡**：首字母头像 + 昵称/邮箱 + 用量摘要行（承接 `settings-usage.tsx` 数据）；
         - **`Bot 与设备` 组**：`权限与审批规则`（副标题显示当前规则数）、`管理你的设备`（副标题显示在线 Runner 数）、`记忆库`；
         - **`偏好设置` 组**：`推送通知开关`、`外观主题（跟随系统 / 深色 / 浅色）`、`语言（跟随系统 / 中文 / English）`、`触感反馈（Haptics）开关`；
         - **`账号与安全` 组**：点击进入二级页 `settings/account.tsx`（承接 `account-security.tsx`：会话管理、修改密码、应用内删除账号）；
         - **`关于与合规` 组**：外链打开 Web 的 `快速开始`、`隐私政策`、`服务条款` + 当前 App 版本号 + `退出登录`。

### 2.4 Mobile 首次引导（Onboarding）与 OLED 暗色视觉精修（`apps/mobile` + `DESIGN.md`）

- **3 屏极简首次引导（`apps/mobile/src/onboarding.tsx`）**：
  - 首次登录本机时展示（本地持久化已读标记，右上角可跳过，支持在「我的」里重新查看）：
    1. **认识 Kipivo**：你的常驻 AI 工程队友；
    2. **把任务交给你的 Bot**：手机一句话派活，支持附件与定时巡检；
    3. **在你的电脑中隔离工作**：本机 Worktree 跑测试、产出 Diff，手机一键批准合并。
- **主题与基础组件升级（`apps/mobile/src/theme.ts`、`apps/mobile/src/ui.tsx`）**：
  - 优化暗色模式为低噪 OLED 层级（深炭黑画布 `#0D0E10`、深灰圆角卡片 `#181A1E`、极细分割线 `#262930`），浅色模式保持清爽纸面层次；新增用户可选主题覆盖（`system | dark | light`）与触感反馈开关持久化；
  - 封装 `GroupedCard`、`GroupedRow`、`SegmentedControl`、`DevicePickerSheet`、`EmptyState`。
- **文档同步**：更新 [DESIGN.md](../DESIGN.md) 的 `Layout` 与 `Colors` 章节，登记三端新布局规范与暗色卡片层级。

## 3. 验收标准

1. **后端单测**：`apps/api` 覆盖 `routines.listWorkspace` 跨空间隔离、归属校验与空数据/多 Bot 聚合排序。
2. **Web / Desktop**：
   - 左侧栏在宽屏、折叠态、窄屏抽屉态切换正常，Keyboard 焦点与 `Escape` 归还无回归；
   - `apps/web/test/build-output.test.ts` 通过（公开页零 `@kipivo/blocks` / `@kipivo/client` 泄漏）；
   - `bun run test:e2e`（Playwright 黄金链路）全绿；
   - `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
3. **Mobile**：
   - 4-Tab（`任务` / `定时任务` / `发现` / `我的`）跳转、左上角设备切换 Bottom Sheet、分段控制、首次引导跳过与恢复、二级设置页（会话/改密/注销）全部可正常渲染与交互；
   - 补齐 Mobile 纯逻辑单测（设备筛选、主题偏好与 Onboarding 状态）；
   - `bun --filter @kipivo/mobile typecheck`、`npx expo-doctor`、`EXPO_PUBLIC_API_URL=https://next.kipivo.com npx expo export --platform android` 全部通过。
4. **全仓门禁**：`bun run check`、`bunx turbo run typecheck build` 全绿，所有新增文案完整写入 `packages/i18n/messages/en.json` 与 `zh.json`。
