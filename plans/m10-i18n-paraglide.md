# M10：`packages/i18n` 迁移至 `@inlang/paraglide-js`（保留 `zustand` 响应式切换）

> 动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`packages/i18n/`、`packages/blocks/src/shared.tsx`、`apps/web/`、`apps/desktop/`、`apps/mobile/`。
> **范围红线**：
>
> - `packages/i18n` 属于“纯平台无关层”：主入口 `.`、`./messages`、`./runtime`、`./errors` 严禁依赖 Node/Bun/DOM 专属 API（确保 `apps/mobile` Metro 与 `apps/web` / `apps/desktop` 通用）；仅 `./vite` 与 `./server` 子路径允许面向 Node/Vite。
> - `zustand` 仅用于纯内存 per-provider store，**严禁在 `packages/i18n` 内使用 `zustand/middleware` 绑定 `localStorage`**；持久化由各端宿主自行处理。
> - 不自研 `kpdev` 脚本，编译流程通过 `turbo.json` 任务依赖自动编排。
> - 移除仓库中所有 `@lingui/core`、`@lingui/react` 依赖。

## 1. 目标

将 `packages/i18n` 从 Lingui 运行时字典平滑迁移至 `@inlang/paraglide-js` 编译期函数方案，同时保留无刷新切换语言（`zustand` per-provider store）、`<tag>` 富文本渲染（`renderMarkup` / `stripMarkup`）、协议 `ErrorCode` 编译期穷举映射，以及 Web / Desktop / Mobile 三端统一消费能力。

## 2. 交付清单

### 2.1 `packages/i18n` 底座与子路径设计

- 接入 `@inlang/paraglide-js`、`@inlang/plugin-message-format` 与 `zustand`（在根 `package.json` `catalog` 锁定稳定版）。
- 目录结构：
  - `project.inlang/settings.json`：`baseLocale: "en"`，`locales` 与现有三端语言配置保持一致（如 `["en", "zh-CN"]` 或 `["en", "zh"]`），`pathPattern: "./messages/{locale}.json"`。
  - `messages/en.json`、`messages/zh*.json`：迁移现有 `packages/i18n/src/locales/` 中全部词条为扁平 `camelCase` key（如 `reviewApprove`、`errorExecutorFailed`、`mobileProjects`），校验零遗漏。
  - `generated/`（加入 `.gitignore` 与 `.oxlintrc.json` / `.oxfmtrc.json` 忽略）：由 `"compile": "paraglide-js compile --project ./project.inlang --outdir ./generated --silent"` 生成。
- 导出子路径（`sideEffects: false`）：
  - `.`（`./src/index.ts`）：导出 `createLocale`（`LocaleProvider`、`useLocale`、`useSetLocale`）、`renderMarkup`、`stripMarkup`。
    - `createLocale(runtime)` 使用 `zustand` + `zustand/vanilla`（`createStore` + `useStore` + `createContext`）实现每棵渲染树独立的 locale store，保证 SSR 请求隔离、无刷新切换，且仅订阅 `useSetLocale()` 的组件不触发无谓重渲染。
    - `renderMarkup` / `stripMarkup` 解析文案中的 `<tag>…</tag>` / `<tag/>` 为 React 节点或纯文本（未知 tag 保留文本内容，供 `aria-label` 与富文本链接复用）。
  - `./messages`（`./generated/messages.js`）：供各端直接 `import * as m from "@kipivo/i18n/messages"` 按需 Tree-shaking。
  - `./runtime`（`./generated/runtime.js`）：`getLocale`、`setLocale`、`locales`、`isLocale`。
  - `./errors`（`./src/errors.ts`）：导出 `errorMessage(code: ErrorCode, locale?: Locale)` 与 `actionErrorMessage(error: unknown, locale?: Locale)`，内部使用 `Record<ErrorCode, ...>` 强类型穷举全部协议错误码，独立子路径不污染营销页 Tree-shaking。
  - `./server`（`./generated/server.js`）：供 `apps/web`（TanStack Start）SSR 中间件使用。
  - `./vite`（`./src/vite.ts`）：封装 `paraglide()` Vite 插件（内置 `project` 与 `outdir` 路径），仅 Web / Desktop 的 `vite.config.ts` 使用。

### 2.2 Turbo 编排与单测（替代 `kpdev`）

- 在 `turbo.json` 增加 `compile` 任务（`inputs: ["messages/**", "project.inlang/**"]`、`outputs: ["generated/**"]`），让 `typecheck`、`build`、`test` 依赖 `"^compile"` / `"compile"`，确保 `bun run check` 与 `turbo run typecheck build` 自动先编译词条并命中缓存。
- `packages/i18n` 单测覆盖：
  - `messages` 完整性测试（源语言与译文 key 对齐、非空、参数占位符一致）；
  - `errors` 测试（覆盖 `@kipivo/protocol` 全部 `errorCode.options` 与 `actionErrorMessage`）；
  - `markup` 测试（`<tag>` 嵌套、自闭合、未知 tag 降级、`stripMarkup`）；
  - `locale` 测试（`LocaleProvider` 隔离、无刷新切换与持久化回调解耦）。

### 2.3 三端宿主与 `packages/blocks` 迁移

- `packages/blocks`：移除 `@lingui/react`，改用 `useLocale()` + `@kipivo/i18n/messages`（显式传 `{ locale }` 实现无刷新响应）与 `@kipivo/i18n/errors`。
- `apps/web`（TanStack Start）：接入 `@kipivo/i18n/vite` 插件与 `<LocaleProvider>`；Web 首页（`landing.tsx` / `(marketing)` / `(docs)`）仅引用 `@kipivo/i18n/messages` 保持最小包体且不引入 `blocks` / `client`。
- `apps/desktop`（Tauri SPA）：接入 `@kipivo/i18n/vite` 插件与 `<LocaleProvider>`（由桌面宿主持久化偏好），验证 SPA Mode 与 CSP 无冲突。
- `apps/mobile`（Expo Metro）：使用预编译产物 `@kipivo/i18n`、`@kipivo/i18n/messages`、`@kipivo/i18n/errors`（**严禁引用 `./vite` 与 `./server`**），通过 `expo-localization` 初始化 `<LocaleProvider>`，验证无 DOM/Node 报错且 Metro 导出正常。
- 若仓库仍保留组件预览环境，同步切换为 `<LocaleProvider>` 并验证中英无刷新切换。

## 3. 验收标准

1. `bun.lock` 与各 `package.json` 中已彻底移除 `@lingui/*`，`packages/i18n` 使用 `zustand` 且无 `localStorage` / DOM 耦合。
2. `bun run check` 全绿（自动触发 `compile` 并通过 `packages/i18n` 全部单测与 `.oxlintrc.json` 边界规则）。
3. `bunx turbo run typecheck build` 全绿（含 `apps/web/verify-build.ts`）。
4. `bun run test:e2e`（Playwright 3 条黄金主链路）全绿。
5. `apps/mobile` 的 `tsc --noEmit`、`npx expo-doctor` 及 iOS / Android Metro 导出通过。
6. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
