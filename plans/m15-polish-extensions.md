# M15：体验打磨与高杠杆扩展（Markdown、双栏 Diff、外部 Skill 导入、Mobile 流畅度与 CLI 分发）

> 前置条件：M0–M14、统一邮箱密码 / Web PKCE 登录及 Nitro + 目录重构均已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 和 [DESIGN.md](../DESIGN.md)。
> **安全与边界红线**：
>
> - 严守 `.oxlintrc.json` 依赖边界：`apps/mobile` 禁止引用 `@kipivo/ui` / `@kipivo/blocks`。
> - 外部 `SKILL.md` 导入必须走现有 `integrationFetch`（SSRF 防护 + 体积上限），**只解析纯 Markdown 指令正文，严禁下载或执行附带脚本/hooks**。
> - Markdown 渲染禁止 `dangerouslySetInnerHTML` 注入未清洗 HTML，链接仅放行 `http:` / `https:` / `mailto:`，外部链接强制 `rel="noopener noreferrer"`。

## 1. 目标

在 1.0 主体能力全部落地的底座上，用最小改动补齐高频日常使用中最影响手感的 5 处体验与分发细节。

## 2. 交付清单

### 2.1 Bot 对话流 Markdown 渲染（`packages/blocks`）

- 引入轻量流式 Markdown 渲染（如 `streamdown` 或 `react-markdown` + `remark-gfm`），升级 Bot 对话纯文本渲染：
  - 支持标题、列表、GFM 表格、引用、行内代码与围栏代码块；
  - 围栏代码块右上角提供一键复制按钮（复用 `HostProvider.copyText`）与语言标识；
  - 拦截 `javascript:` / `data:` 等危险协议与原始内联 HTML；
  - 补充单测验证危险协议与原始 HTML 标签不会被执行。

### 2.2 Diff 审核区增强（`packages/blocks/src/review/`）

- 增加 **Unified / Split（单栏 / 双栏）** 视图切换（宽屏支持双栏对比，窄屏自动回退单栏）。
- 每个变更文件头增加一键复制文件路径与单文件折叠/展开交互。
- 完整保留既有 `headSha` 校验、截断二次确认弹窗、500 行分页与键盘焦点归还行为。

### 2.3 外部 `SKILL.md` 一键导入（`packages/protocol` + `apps/api` + `packages/blocks`）

- 新增 `skills.import` oRPC procedure：
  - 支持输入 `https://...` 的 `SKILL.md` URL 或简写 `owner/repo`（解析到 GitHub 默认分支 `SKILL.md`）；
  - 强制走 `apps/api/src/integrations/network.ts` 的 `integrationFetch`（防 SSRF、禁 3xx 重定向绕过、单文件上限 64KB）；
  - 解析 YAML frontmatter（提取 `name` / `description`）与 Markdown 正文写入当前 Workspace 的 `skills` 表，忽略任何非文本或脚本内容；
  - 补充单测（mock HTTP）覆盖正常导入、SSRF 私网拦截、超限拒绝与跨空间隔离。
- Web / Desktop 的 Skills 管理页新增「从 URL / GitHub 导入」入口，同步补齐 `@kipivo/i18n` 中英文词条。

### 2.4 Android / Mobile 长列表流畅度（`apps/mobile`）

- 引入 `@shopify/flash-list` 替换 Bot 对话流与 Run 事件时间线等长列表容器，保障 Android 设备滚动帧率与内存稳定。
- 核查 Android 软键盘弹出（`KeyboardAvoidingView`）与底部导航栏安全区留白。

### 2.5 Rust CLI 自动化分发（`.github/workflows/`）

- 新增 `.github/workflows/cli-release.yml`（按 `cli-v<version>` tag 触发）：自动构建 macOS（arm64 / x86_64）与 Linux（x86_64 / arm64）静态 `kipivo` 二进制上传 GitHub Releases，附带 `sha256sum` 校验文件与极简安装脚本说明。

## 3. 验收标准

1. `bun run check` 全绿（含 Markdown 安全单测、外部 `SKILL.md` 导入与 SSRF 单测）。
2. `bunx turbo run typecheck build` 全绿（含 `apps/web` Nitro 产物测试）。
3. `bun run test:e2e`（Playwright 黄金链路）全绿。
4. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 `EXPO_PUBLIC_API_URL=https://next.kipivo.com npx expo export --platform android` 全部通过。
5. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
