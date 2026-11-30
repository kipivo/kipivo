# M16A：全仓 `workbench` → `console` 重命名与 `/console` 路径规范化

> **执行顺序**：Wave 1 · 第 1 个（紧接 M16 之后、M16B 布局重构之前）。
> **前置条件**：M16 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、[DESIGN.md](../DESIGN.md) 与 `apps/web/vite.config.ts`。
>
> **范围与边界红线**：
>
> - 本里程碑是**纯重命名 + URL 入口规范化**，不改数据库 Schema、不改 oRPC / Runner WS 协议契约、不新增业务功能。
> - **先改规范文档，再改代码**：同步更新 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 与 [DESIGN.md](../DESIGN.md) 中所有 `workbench` / `(workbench)` / `/workspaces/...` 描述为 `console` / `(console)` / `/console/workspaces/...`。
> - 严守公开页（`/` 落地页、`(marketing)`、`(docs)`、`(auth)`）零 `@kipivo/blocks` / `@kipivo/client` 引用红线，同步更新 `apps/web/vite.config.ts` 的 `verifyPublicBundle()` 正则与 `.oxlintrc.json`，不得削弱任何构建期或静态检查。
> - 兼容既有书签与推送链接：对旧路径 `/workspaces/$workspaceId` 及其子路径提供平滑重定向至 `/console/workspaces/$workspaceId/...`，不直接 404 断链。
> - 保持 Web 与 Desktop 的 `(console)` 路由文件严格一一对应。

## 1. 目标

在进入 M16B 三端布局重构之前，一次性将整个仓库的 **对外文案、URL 路径、TanStack Router 路由分组、共享包目录与内部代码符号** 从 `workbench` 彻底统一为 `console`，实现「官网公开页归 `/`（及 `/en`、`/zh`）、控制台统一归 `/console`」的清晰信息边界，为未来随时独立拆分官网做好零摩擦铺垫。

## 2. 交付清单（施工级明细）

### 2.1 对外文案与多语言（`packages/i18n`）

- 将 `packages/i18n/messages/en.json`、`packages/i18n/messages/zh.json` 与 `packages/i18n/src/copy.ts` 中的 `Workbench` / `工作台` 统一替换为 `Console` / `控制台`（同步更新对应 message key，确保无遗漏引用）。

### 2.2 共享包目录与符号全量重命名（`packages/blocks`）

- 重命名目录与文件：
  - `packages/blocks/src/workbench/` → `packages/blocks/src/console/`
  - `packages/blocks/src/workbench.tsx` → `packages/blocks/src/console.tsx`
  - `packages/blocks/src/workbench.css` → `packages/blocks/src/console.css`
  - `packages/blocks/src/workbench-paths.ts` → `packages/blocks/src/console-paths.ts`
- 更新导出符号与 CSS：
  - `workbenchPaths` → `consolePaths`（路径统一以 `/console` 为前缀：入口 `/console`，工作区 `/console/workspaces/${workspaceId}` 及其子路由 `bots` / `activity` / `projects` / `tasks` / `runs` / `settings` / `integrations` / `runners`）；
  - `workbenchParams` → `consoleParams`、`workbenchSearch` → `consoleSearch`；
  - `WorkbenchHost` / `WorkbenchLayout` / `WorkbenchContext` 等导出符号统一改名为 `ConsoleHost` / `ConsoleLayout` / `ConsoleContext`；
  - 同步更新 `packages/blocks/package.json`、`packages/blocks/src/index.ts` 及包内全部引用与测试（如 `review-artifacts.test.js`）。

### 2.3 Web 与 Desktop 路由与 URL 规范化（`apps/web` + `apps/desktop`）

- **URL 与路由分组重构**：
  - 将 `apps/web/src/routes/(workbench)/` 与 `apps/desktop/src/routes/(workbench)/` 均重命名为 `(console)/`，并将控制台路由统一挂在 `/console` 下：
    - 控制台入口：`/console`（原 `(workbench)/index.tsx` → `(console)/console/index.tsx`）
    - 空间业务页：`/console/workspaces/$workspaceId/...`（`bots`、`activity`、`projects`、`tasks`、`runs`、`runners`、`integrations`、`settings`，Web 与 Desktop 一一对应）
  - **Web 根路径 `/` 语义明确**：
    - 未登录访问 `/` 展示公开落地页（`landing.tsx`）；已登录访问 `/` 展示带「进入控制台 `/console`」主入口（或按既有 SSR preflight 行为直接呈现控制台入口跳转，但确保 `/` 公开态不拉取 `@kipivo/blocks` / `@kipivo/client`）；
    - 登录成功与已登录访问 `/sign-in` 默认跳转至 `/console`。
  - **旧路径兼容重定向**：
    - 为 `/workspaces/$workspaceId` 及 `/workspaces/$workspaceId/$` 增加兼容重定向路由，统一跳转至 `/console/workspaces/$workspaceId/...`（`308` 或客户端等价 `redirect`）。
  - **Desktop 根路径 `/`**：
    - `apps/desktop` 是纯控制台桌面壳，打开 `/` 自动重定向至 `/console`（保留 Deep Link 登录与会话门禁行为不变）。
- **重命名宿主辅助文件**：
  - `apps/web/src/signed-in-workbench.tsx` → `apps/web/src/signed-in-console.tsx`
  - `apps/web/src/workbench-components.tsx` → `apps/web/src/console-components.tsx`
  - 重新生成 `apps/web/src/routeTree.gen.ts` 与 `apps/desktop/src/routeTree.gen.ts`；
  - 同步更新 `apps/desktop/src-tauri/capabilities/default.json` 中的描述文本与 `apps/web/src/app.css` / `apps/desktop/src/app.css`。

### 2.4 构建校验、Nitro 缓存、SEO、Lint 与 E2E 对齐

- **`apps/web/vite.config.ts`**：
  - Nitro `routeRules` 新增 `"/console": noStore`、`"/console/**": noStore`（保留 `"/workspaces/**": noStore`）；
  - 更新 `verifyPublicBundle()` 的 `publicModule` 正则（`(workbench)` → `(console)`）与 `routeSchemas` 正则（`workbench-paths.ts` → `console-paths.ts`），断言公开页仍零 `@kipivo/blocks` / `@kipivo/client` 泄漏。
- **`apps/web/src/routes/robots[.]txt.ts`**：新增 `Disallow: /console/`（同时保留 `Disallow: /workspaces/`）。
- **`scripts/verify-client-css.ts`**、**`.oxlintrc.json`**、**`apps/web/test/build-output.test.ts`**、**`tests/e2e/golden.spec.ts`**：同步更新路由路径、正则与测试断言（只增强或等价对齐，绝不弱化覆盖范围）。
- **文档同步**：更新 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、[DESIGN.md](../DESIGN.md)、`apps/web/README.md` 与 `apps/desktop/README.md`。

## 3. 验收标准

1. **零残留校验**：除 `plans/m0`–`m16` 历史归档计划外，活跃代码与核心规范文档中不存在遗漏的 `workbench` 路径、导入或导出符号（`git grep -i workbench apps/ packages/ scripts/ tests/ AGENTS.md ARCHITECTURE.md DESIGN.md` 返回空）。
2. **构建与产物验证**：
   - `apps/web` 的 `verifyPublicBundle()` 正常生效；
   - `apps/web/test/build-output.test.ts` 全绿（覆盖 `/console` `no-store`、`/robots.txt` 含 `Disallow: /console/`、旧路径 `/workspaces/...` 正确重定向至 `/console/workspaces/...`、公开页缓存与 SEO 元数据不回归）。
3. **全仓门禁**：
   - `bun run check` 全绿；
   - `bunx turbo run typecheck build` 全绿；
   - `bun run test:e2e`（Playwright 黄金链路）全绿；
   - `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 Android Metro 导出通过；
   - `apps/desktop`：`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
