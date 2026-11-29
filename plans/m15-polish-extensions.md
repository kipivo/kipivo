# M15：体验打磨与高杠杆扩展（Markdown、双栏 Diff、外部 Skill 导入、Mobile 流畅度与 CLI 分发）

> 前置条件：M0–M14、统一邮箱密码 / Web PKCE 登录及 Nitro + 目录重构均已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 和 [DESIGN.md](../DESIGN.md)。
> **安全与边界红线**：
>
> - 严守 `.oxlintrc.json` 依赖边界：`apps/mobile` 禁止引用 `@kipivo/ui` / `@kipivo/blocks`。
> - 外部 `SKILL.md` 导入必须复用 `apps/api/src/integrations/network.ts` 的 `integrationFetch`（SSRF 防护、禁 3xx 重定向、64KB 硬上限），**只解析纯 Markdown 指令正文，严禁下载或执行附带脚本/hooks**。
> - Markdown 渲染禁止 `dangerouslySetInnerHTML` 注入未清洗 HTML；链接仅允许 `http:`、`https:`、`mailto:`，外部链接强制 `target="_blank" rel="noopener noreferrer"`。

## 1. 目标

在 1.0 主体能力全部落地的底座上，用最小改动补齐高频日常使用中最影响手感的 5 处体验与分发细节。

## 2. 交付清单（施工级明细）

### 2.1 Bot 对话流 Markdown 渲染（`packages/blocks/src/bots/`）

- 在 `packages/blocks` 接入轻量流式 Markdown 渲染组件（`streamdown` 或 `react-markdown` + `remark-gfm`，锁定稳定版进根 `package.json` `catalog`）。
- 封装 `packages/blocks/src/bots/markdown.tsx`：
  - 支持标题、有序/无序列表、GFM 表格（带横向滚动容器防窄屏撑爆）、引用、行内代码与围栏代码块；
  - 围栏代码块右上角展示语言标识与**一键复制按钮**（复用 `HostProvider.copyText`，复制成功给出无障碍状态反馈）；
  - 链接协议白名单校验（仅放行 `http:` / `https:` / `mailto:`，拒绝 `javascript:` / `data:` / `vbscript:`），原始 HTML 标签按纯文本转义不执行。
- 替换 `packages/blocks/src/bots/bot-conversation.tsx` 中助手/系统消息的纯文本渲染。
- 单测（`packages/blocks/src/bots/markdown.test.js`）：验证 GFM 表格与代码块解析、危险协议链接被拦截、原始 `<script>` / `<img onerror>` 不被渲染为可执行 HTML。

### 2.2 Diff 审核区增强（`packages/blocks/src/review/`）

- 在 `packages/blocks/src/review/unified-diff.tsx` 与 `diff-review-pane.tsx` 中增加：
  - **Unified / Split（单栏 / 双栏）** 视图切换按钮：宽屏（`>= 1024px`）允许双栏左右对比，窄屏自动回退单栏；
  - 每个变更文件头增加 **一键复制文件路径**（`HostProvider.copyText`）与 **折叠/展开单文件** 开关；
  - 完整保留既有 `headSha` 校验、截断二次确认弹窗、500 行分页与 `Escape` 焦点归还。
- 单测：覆盖 Split 行对齐算法（纯增/纯删/修改 hunk）与空 Diff 降级。

### 2.3 外部 `SKILL.md` 一键导入（`packages/protocol` + `apps/api` + `packages/blocks`）

- **协议契约（`packages/protocol/src/rpc.ts`）**：
  - 新增 `skills.import`：输入 `{ workspaceId: id, source: z.string().trim().min(1).max(2000) }`，输出 `skill`。
  - 错误码补充：`skill_source_invalid`、`skill_fetch_failed`、`skill_too_large`（同步补齐 `packages/i18n/src/errors.ts` 与 `en.json` / `zh.json`）。
- **控制面实现（`apps/api/src/bots/` + `apps/api/src/rpc/bots.ts`）**：
  - 支持两种输入格式：
    1. 完整 HTTPS URL（如 `https://raw.githubusercontent.com/<owner>/<repo>/main/SKILL.md`）；
    2. 简写 `owner/repo` 或 `owner/repo/path/to/SKILL.md`（规范化为 `https://raw.githubusercontent.com/<owner>/<repo>/HEAD/...`）。
  - 强制经 `integrationFetch` 拉取，响应体硬上限 `64 * 1024` 字节；
  - 解析可选 YAML frontmatter（仅提取 `name`、`description` 字符串）与正文，写入当前 Workspace 的 `skills` 表（校验 `ownedWorkspace`，同空间重名冲突返回明确错误）。
- **前端界面（`packages/blocks/src/bots/bot-settings/skills.tsx`）**：
  - 新增「从 URL / GitHub 导入」折叠表单（遵循 `<details>` / 精简表单原则），导入后自动刷新当前空间 Skills 列表。
- **单测（`apps/api/test/`）**：使用 mock HTTP 覆盖正常导入、frontmatter 解析、私网/回环 SSRF 拦截、>64KB 拒绝、非 `owner/repo` 非法输入与跨空间越权拦截。

### 2.4 Android / Mobile 长列表流畅度（`apps/mobile`）

- 在 `apps/mobile` 安装 `@shopify/flash-list`（与当前 Expo SDK 58 / React Native 0.88 兼容的稳定版）。
- 替换 `apps/mobile/src/app/bots/[botId].tsx` 对话流与 `apps/mobile/src/app/runs/[runId].tsx` 事件列表为 `FlashList`（配置合理 `keyExtractor` 与稳定渲染项）。
- 核查 Android 软键盘弹出（`KeyboardAvoidingView`）与底部导航栏安全区留白，确保输入框不被遮挡。

### 2.5 Rust CLI 自动化分发（`.github/workflows/cli-release.yml`）

- 新增 `.github/workflows/cli-release.yml`（触发条件：`push.tags: ["cli-v*"]` 与 `workflow_dispatch`）：
  - 矩阵构建 `aarch64-apple-darwin`、`x86_64-apple-darwin`、`x86_64-unknown-linux-gnu`、`aarch64-unknown-linux-gnu` 四个目标的 `kipivo` 静态/发布二进制；
  - 打包 `.tar.gz` 并生成 `SHA256SUMS.txt` 上传至 GitHub Release；
  - 在 `scripts/install-cli.sh` 提供极简安装脚本（校验平台与 SHA256 后安装到 `~/.local/bin/kipivo`），并在根 `README.md` 补充一行安装说明。

## 3. 验收标准

1. `bun run check` 全绿（含 Markdown 安全单测、Split Diff 单测、外部 `SKILL.md` 导入与 SSRF 单测）。
2. `bunx turbo run typecheck build` 全绿（含 `apps/web` Nitro 产物测试）。
3. `bun run test:e2e`（Playwright 黄金链路）全绿。
4. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 `EXPO_PUBLIC_API_URL=https://next.kipivo.com npx expo export --platform android` 全部通过。
5. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
