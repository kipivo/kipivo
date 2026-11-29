# M16：公网防护加固、账号自助管理与公开合规页

> 前置条件：M15 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：
>
> - 所有限流、会话治理与可选发信能力均内聚在 `apps/api/src/`，不拆微包、**不引入独立邮件队列或通用 `background_jobs` 表**。
> - 公开合规页直接落在 `apps/web/src/routes/(docs)/`，**不重建独立 `apps/docs` 应用**，且严守公开页零 `@kipivo/blocks` / `@kipivo/client` 引用红线。
> - 不在此阶段引入 Passkey、2FA、Turnstile、团队组织 RBAC 或反向 MCP Server（均保留至 V2）。

## 1. 目标

补齐公网部署与 Mobile 应用商店上架前必需的最后三块安全与合规拼图：基于 Redis 的接口限流与会话治理、账号自助管理（修改密码 / 应用内删除账号 / 可选重置密码），以及中英双语 Privacy Policy 与 Terms of Service 页面。

## 2. 交付清单

### 2.1 API 速率限制、统一安全头与会话治理（`apps/api` + `packages/protocol`）

- **Redis 速率限制**：在 `apps/api/src/control-plane/` 基于现有 Redis 客户端实现轻量固定/滑动窗口限流中间件，覆盖认证接口（登录/注册/重置密码）、文件上传与高危变更接口；超限返回 `429` 与 `Retry-After`（测试环境支持配置放宽或注入）。
- **统一安全响应头**：为控制面响应统一补齐 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 等基线安全头。
- **单账号会话上限与设备管理**：
  - 限制单账号最大活跃会话数（超限时淘汰最旧会话）；
  - 新增 oRPC procedure 列出当前账号的活跃会话（脱敏展示创建时间、最近活跃时间、是否当前会话，绝不暴露 session token）并支持一键吊销指定会话或吊销全部其他会话，记录 `category=security_audit` 审计日志。

### 2.2 账号自助：修改密码、应用内删除账号与可选重置密码（`apps/api` + `apps/web` + `apps/desktop` + `apps/mobile`）

- **修改密码**：Settings 页面支持已登录用户验证原密码后修改为新密码（≥12 位），并可选择同时撤销其他设备会话。
- **应用内删除账号（满足 Google Play / App Store 审核硬要求）**：
  - 需显式二次确认（及邮箱密码账号校验当前密码）；
  - 服务端事务内撤销全部会话、清理 `push_tokens` / `runner_tokens`、标记/清理所属工作空间关联资源与存储文件，记录脱敏审计日志。
  - Web、Desktop、Mobile（设置页）均提供入口。
- **可选轻量忘记/重置密码**：
  - 在 `apps/api/src/auth/` 定义极薄的 `EmailAdapter` 接口（如默认提供 Resend HTTPS API 适配器，通过环境变量开启；**未配置发信密钥时自动隐藏忘记密码入口，不影响纯个人自托管运行**）；
  - 复用 Better Auth 原生密码重置流，不新建队列或任务表。

### 2.3 中英双语公开合规页与 Web SSR 完整 SEO（`apps/web` + `packages/i18n`）

- 在 `apps/web/src/routes/(docs)/` 新增：
  - `/$lang/privacy`（Privacy Policy，中英双语）
  - `/$lang/terms`（Terms of Service，中英双语）
  - 充实 `/$lang/docs` 为「3 分钟快速开始指南」（Web 注册 → Desktop/CLI `login` & `link` → 派第一个任务 → Android APK 安装）。
- 补齐 SSR SEO 与分享元数据：
  - 新增 `/robots.txt`（屏蔽 `/workspaces/*`、`/sign-in`、`/desktop-sign-in`、`/mobile-sign-in`、`/api/*`）与 `/sitemap.xml`（列出全部中英公开页）；
  - 公开页 `<head>` 补齐 `canonical`、`alternate hreflang`（`en` / `zh` / `x-default`）及 `og:title` / `og:description` / `og:image`。
- Nitro 缓存与首屏体验：
  - 在 `apps/web/vite.config.ts` 的 Nitro `routeRules` 中，为公开页配置 `Cache-Control: public, max-age=300, stale-while-revalidate=86400`，认证页与工作台保持 `no-store`；
  - 在 `(workbench)` 路由做轻量 SSR 会话预检（仅基于请求 Cookie，不把控制面业务逻辑搬进 Web），减少已登录用户刷新工作台时的首屏闪烁。
- 沿用公开页布局，在落地页与登录页底部提供 Privacy / Terms 链接，确保公开页零 `@kipivo/blocks` / `@kipivo/client` 引用。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 速率限制触发 `429` 与正常放行；
   - 活跃会话列表脱敏、吊销其他会话、单账号会话上限淘汰；
   - 修改密码（含短密码与原密码错误拦截）、删除账号（会话失效、推送与 runner token 清理）；
   - 忘记/重置密码在配置 mock `EmailAdapter` 时正常走通，未配置时接口关闭且不影响系统启动。
2. `bun run check` 全绿。
3. `bunx turbo run typecheck build` 全绿（含 `apps/web` 产物测试与公开页零工作台代码泄漏校验）。
4. `bun run test:e2e`（Playwright 黄金链路）全绿。
5. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 Android Metro 导出通过。
6. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
