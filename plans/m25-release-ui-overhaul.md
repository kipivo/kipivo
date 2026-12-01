# M25：发布级 UI/UX 重塑（Airy Precision · 纯 Apache-2.0）

> **执行顺序**：Wave 6 · 对外发布前置专项（紧接 M24 之后，拆为 `M25A – M25D` 四个可独立截图验收的子阶段）。
> **前置条件**：`M0 – M24` 已合入 `main` 且 `bun run check`、`bun run test:e2e` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 与 [DESIGN.md](../DESIGN.md)。
>
> **工程与合规红线**：
>
> - **100% 纯净 Apache-2.0（Clean-room）**：所有视觉与动效代码均基于现有 `shadcn + @base-ui/react + Tailwind v4 + tw-animate-css` 与 MIT 协议的 `motion`（`motion/react`）原创实现；严禁混入任何商业专有 UI 源码或需保留第三方专有授权声明的文件。
> - **严格遵守三端与包依赖边界**：
>   - `packages/ui` 只面向 Web / Desktop，不引用其他 `@kipivo` 包；Tailwind v4 `@theme` tokens 与统一动效原语全部沉淀在 `packages/ui`。
>   - `packages/blocks` 严禁引用 Tauri、Expo、React Native API 或写 `if (isDesktop)` 分支。
>   - `apps/mobile` 严禁引用 `packages/ui`、`packages/blocks` 或 `motion`；仅在 React Native 原生样式中同步对齐配色、圆角、状态色与排版节奏。
>   - 公开页（`landing.tsx`、`(marketing)`、`(docs)`、`(auth)`）严禁引用 `packages/blocks` 与 `packages/client`，确保 `apps/web/test/build-output.test.ts` 公开包体隔离检查持续通过。
> - **高频性能红线**：严禁对 500+ 条流式事件时间线、原始终端日志或 5,000+ 行 Diff 的单行套用 `motion` / `layout` JS 动画；严禁与 `@base-ui/react` 的 `starting-style` 叠加双重弹窗动画。
> - **功能与无障碍不回退**：不改变任何已有 RPC 契约、权限边界或核心业务交互；全站中英文（`packages/i18n`）、键盘焦点、`prefers-reduced-motion`、对比度（正文 ≥ 4.5:1）与既有 24 项 E2E 全绿。

---

## 1. 目标与视觉定位

将 Kipivo 从“功能原型级后台”升级为**对外发布级 AI Agent 控制面**，定位为 **Airy Precision（清透精密风）**：

- **告别厚重企业灰蓝框感**：以高对比中性画布 + 纯白/深墨抬升卡片 + 极细 hairline 边框 + 克制双层柔和阴影，替代当前 `#edf0f4` 灰蓝底与 `#174e9d` 传统蓝按钮；
- **突出 AI Agent 工作流核心对象**：让 **Agent Inbox（Needs you / Running / Done）**、**极简底部派活框**、**Steer / Queue 实时干预**、**Subagent 树与耗时瀑布条**、**Proof-of-Work Diff 审核台** 一眼可扫、决策动作直达；
- **统一克制动效**：Tabs、Inbox 和 Settings 使用 Base UI `Tabs.Indicator` 与 CSS 过渡。公开页只使用 CSS。Console 用轻量 Motion 处理卡片展开、Steer 滑入与状态微反馈。

---

## 2. 分阶段交付清单（`M25A – M25D`）

### M25A：设计系统底座、`theme.css` 升级、原子组件与轻量 `motion` 基础设施

- **更新 [DESIGN.md](../DESIGN.md) 与 `packages/ui/src/theme.css`**：
  - **浅色画布**：清透中性画布 `#fafafa`、纯白卡片 `#ffffff`、柔和次级表面 `#f4f4f5`、深墨正文 `#111318`、次级文字 `#5c6470`、hairline 边框 `rgba(17, 19, 24, 0.09)`（fallback `#e5e7eb`）、深墨黑主按钮 `#111318`（前景 `#ffffff`）+ 精确信息蓝 `#2563eb`；
  - **深色画布（OLED 友好中性炭黑）**：画布 `#0a0b0e`、卡片 `#121418`、抬升 `#181b21`、正文 `#f3f4f6`、次级 `#9aa3b2`、hairline 边框 `rgba(255, 255, 255, 0.09)`（fallback `#232730`）、亮白主按钮 `#f3f4f6`（前景 `#0a0b0e`）；
  - **语义状态胶囊色板**：`running`（柔和蓝底 + 高对比蓝字）、`needs-you`（柔和琥珀底 + 琥珀字）、`done`（柔和翠绿底 + 翠绿字）、`failed`（柔和玫红底 + 玫红字）、`neutral`（中性灰）；统一支持脉冲呼吸点动画（遵守 `prefers-reduced-motion`）；
  - **层级阴影与排版**：新增 `--shadow-card`、`--shadow-float`、等宽数字 `tabular-nums` 工具类与清晰的字号/行高阶梯。
- **轻量 `motion` 底座（`package.json` + `packages/ui/src/motion.ts` + `apps/web` + `apps/desktop`）**：
  - 根 `package.json` `catalog` 锁定 `motion`（MIT），仅引入 `packages/ui`（及按需 `packages/blocks`）；
  - 新增 `packages/ui/src/motion.ts`：统一导出 `<MotionRoot>`（内置 `<LazyMotion features={domAnimation} strict>` + `<MotionConfig reducedMotion="user">`）、`m`、统一 `easeOut` / `snappySpring`（`160–200ms`）与安全展开原语；
  - 仅在 Web `(console)` 路由壳与 Desktop 应用壳挂载 `<MotionRoot>`；在 `tests/e2e/playwright.config.mts` 配置 `reducedMotion: "reduce"` 防动画抖动；
  - 公开页零 Motion JS，所有场景只使用 `domAnimation`。确保首屏 Motion 内容使用 `initial={false}`，零水合闪烁。
- **升级 `packages/ui/src/components/*`**：
  - `Button`：新增 `subtle` / `destructive` / `pill` 风格变体，细微 press 反馈与统一焦点环；
  - `Badge`：升级为柔和圆角胶囊，支持可选状态圆点（含 `pulse` 呼吸灯）；
  - `Tabs`：使用 Base UI `Tabs.Indicator` 实现底部/胶囊滑块；
  - 新增 `Card`、`EmptyState`、`Skeleton` 三个通用展示原语；统一打磨 `Input`、`Textarea`、`Select`、`Dialog`、`Popover`、`DropdownMenu`、`Command` 的圆角、hairline 边框与微阴影。

### M25B：公开官网 `/`、文档 `/docs` 与登录入口 `/sign-in` 门面重塑（Persuade & Read）

- **公开官网（`apps/web/src/public-site.tsx`、`landing.tsx`、`public-footer.tsx`）**：
  - 严格保持零 `packages/blocks` / `packages/client` 导入，不破坏公开页包体隔离；
  - 升级顶部通透吸顶导航（品牌标识、Docs、语言切换、Sign in 胶囊按钮）；
  - Hero 区：克制大标题 + 一句话核心主张 + 主次 CTA（进入控制台 / 快速开始）+ 高质感**真实语义产品预览卡片**（展示 Agent Inbox 的 `Needs you / Running / Done` 状态流与 Diff Proof-of-Work 审核卡片，仅使用 CSS，中英文完整覆盖）；
  - 核心工作流 3 段式叙事：**随时派活**（Web / Desktop 悬浮框 / Mobile / IM）→ **隔离执行与验证**（本机 Worktree + `.kipivo.toml` 实测）→ **证据驱动审核合并**（双栏 Diff、行级批注、一键合并或保留分支）；
  - 多端获取区（Web / Desktop / CLI 三行命令一键复制 / Android APK 下载链接）与清爽合规页脚。
- **文档 `/docs` 与登录页 `/sign-in`、`/desktop-sign-in`、`/mobile-sign-in`、`/invitations/$token`**：
  - 优化 `/docs` 70ch 阅读排版、步骤编号卡片与终端命令块质感；
  - 登录/授权/邀请页收口为居中高质感卡片，统一 Passkey / 2FA / GitHub / 邮箱密码的视觉层级与错误反馈。

### M25C：Console 壳层、Agent 核心交互视图与 Diff 审核台重塑（Operate）

- **Console 壳层与导航（`sidebar.tsx`、`layout.tsx`、`command-bar.tsx`）**：
  - 重做 240px 侧边栏与 56px 折叠栏：去除杂乱边线，用极淡底色与 hairline 分隔，突出工作区切换器、待处理计数胶囊、导航分组呼吸感与当前选中态；
  - `Cmd+K` 命令面板升级为浮动毛玻璃/微阴影弹层，分组标识更清晰。
- **极简派活框与 Bot 对话流（`dispatch.tsx`、`quick-dispatch.tsx`、`bot-conversation.tsx`、`bot-run.tsx`、`bot-approval-card.tsx`）**：
  - 底部派活框改为悬浮圆角卡片风格：正文输入区上方留白、底部一行收敛模式药丸（`Run / Analyze / Wait for Go`）、项目/Runner 选择、附件上传与发送按钮；
  - 对话流消息去除多余方框边框，区分用户气泡与 Bot 清爽正文区，Run 状态卡片以柔和边框 + 状态胶囊 + 等宽耗时/费用指标呈现；
  - 运行中三类交互审批卡片（Permission Diff / Question / Plan）与 `Steer / Queue` 干预卡片加入清晰琥珀色「Needs you」视觉锚点与流畅步骤滑入反馈。
- **Agent 核心视图升级（`inbox.tsx`、`subagent-result.tsx`、`run-timings.tsx`、`run-controls.tsx`）**：
  - **Agent Inbox**：支持 `Needs you / Running / Done` 分组筛选（Base UI `Tabs.Indicator` 滑块）与 `AnimatePresence` 卡片展开，直接展示最近步骤与 Approve / Reject / Open 快捷操作； 沿用 `/activity`，前两组读取现有工作区活动，Done 仅列出当前用户在该工作区收到的 `run_completed` / `run_failed` 通知并复用现有通知分页。铃铛未读语义与既有快捷键保持不变。
  - **Subagent 树与 Trace 耗时瀑布**：用细线连接主 Run 与子 Run、展示各阶段耗时条与等宽指标；高频流式事件列表保持零 JS 动画。
- **Proof-of-Work Diff 审核台（`diff-review-pane.tsx`、`diff-file-tree.tsx`、`unified-diff.tsx`、`run-delivery.tsx`、`ai-review.tsx`）**：
  - 文件树与代码区建立清晰主次层级，检查通过/失败徽章直观前置；
  - Diff 行级批注、截断提示、AI 预审摘要卡片去噪，底部固定审核动作栏（批准合并 / 保留分支 / 打回）层次分明。

### M25D：Settings 信息架构分栏重构、`/ops` 对齐与 Mobile 视觉统一

- **Settings 信息架构重构（`packages/blocks/src/console/settings.tsx` 及子面板）**：
  - 将目前单页垂直堆叠的 10+ 表单卡片拆分为清晰的**分栏设置中心**（桌面左侧子导航 / 窄屏顶部可滚 Tab，带 Base UI `Tabs.Indicator` 指示条）：
    1. **通用（General）**：外观主题、语言、诊断上报开关、账号/工作区默认模型与审批偏好；
    2. **团队（Team）**：成员管理、角色调整、邀请链接、主所有者交接与删除团队空间（个人空间自动隐藏）；
    3. **计费与用量（Billing & Usage）**：合并原有重复的旧版 `settings.usage` 与新版 `UsageSettings`，与套餐/Credits 账单统一呈现；
    4. **安全（Security）**：Passkey、2FA/恢复码、会话与账号删除；
    5. **模型与规则（Models & Rules）**：BYOK 模型密钥、项目敏感路径规则、`/` 快捷指令与精选 Connector 目录入口；
    6. **数据与备份（Data）**：工作区授权导出与说明；
  - 兼容现有锚点/聚焦参数（如 `?focus=memory:...` 正常定位）。
- **`/ops` 内部运维台对齐（`apps/web/src/ops-dashboard.tsx`）**：继承新 Token、状态胶囊、等宽指标与柔和表格排版，零功能改动。
- **Mobile 视觉对齐（`apps/mobile`）**：
  - 同步更新 `apps/mobile` 的浅色/OLED 深色画布与卡片色值（对齐新版 `DESIGN.md`）、状态胶囊色板、4-Tab 头部留白、卡片 hairline 边框与空状态引导；严格不引用 `@kipivo/ui` 或 `motion`。

---

## 3. 验收标准

1. **视觉与多视口实拍验收**（每个子阶段完成后在浏览器实拍确认）：
   - Web 覆盖 `1440px`（宽屏）、`1024px`（窄屏）、`390px`（移动端）× 浅色 / 深色双主题，检查官网 `/`、`/docs`、`/sign-in`、Console 对话/Inbox、Diff 审核台、Settings 各分栏无文字截断、无横向溢出、无对比度不足、无 SSR 首屏闪烁。
2. **合规与边界检查**：
   - 确认无任何商业专有 UI 代码混入，全仓保持纯 Apache-2.0；
   - `apps/web/test/build-output.test.ts` 通过（公开页零 `blocks` / `client` 泄漏）；
   - `oxlint` 通过（`apps/mobile` 零 `ui`/`blocks`、`packages/ui` 零其他 `@kipivo` 包）。
3. **全量工程门禁**：
   - `bun run check` 全绿；
   - `bunx turbo run typecheck build` 全绿；
   - `bun run test:e2e` 全部通过（零未捕获控制台错误或 React 警告）；
   - Mobile `typecheck` + `expo-doctor` + Android Metro 导出通过；
   - Desktop `cargo check` + `cargo test` 通过。
