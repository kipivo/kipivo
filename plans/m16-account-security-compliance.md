# M16：公网防护加固、账号自助管理、公开合规页与 Web SSR SEO

> 前置条件：M15 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 和 `apps/api/src/auth/auth.ts`。
> **范围红线**：
>
> - 所有限流、会话治理与可选发信能力均内聚在 `apps/api/src/`，不拆微包、**不引入独立邮件队列或通用 `background_jobs` 表**。
> - 公开合规页直接落在 `apps/web/src/routes/(docs)/`，**不重建独立 `apps/docs` 应用**，严守公开页零 `@kipivo/blocks` / `@kipivo/client` 引用红线。
> - 不在此阶段引入 Passkey、2FA、Turnstile、团队 RBAC 或反向 MCP Server（已归入 M18 / M20）。

## 1. 目标

补齐公网部署与 Mobile 应用商店上架前必需的最后三块安全、自助与 SEO 拼图：基于 Redis 的跨实例限流与会话治理、账号自助（修改密码 / 应用内删除账号 / 可选重置密码），以及完整中英双语合规页与 SSR SEO。

## 2. 交付清单（施工级明细）

### 2.1 API 速率限制、统一安全头与会话治理（`apps/api` + `packages/protocol`）

- **Better Auth `secondaryStorage` 切至现有 Redis**（`apps/api/src/auth/auth.ts`）：
  - 将当前 `rateLimit.storage: "memory"` 升级为复用现有 `Realtime.redis` 的 `secondaryStorage`，实现多实例共享认证限流。
- **控制面业务限流中间件（`apps/api/src/control-plane/rate-limit.ts`）**：
  - 基于 Redis 原子 `INCR + PEXPIRE` 滑动/固定窗口，分桶限流：
    - 认证写接口（登录/注册/修改密码/重置密码）：如 `10 req / min / ip`；
    - 文件上传（`POST /api/files/*`）：如 `30 req / min / user`；
    - 常规 `/rpc/*` 写操作：如 `120 req / min / user`。
  - 超限返回 HTTP `429` + `Retry-After` + `{ error: "TOO_MANY_REQUESTS" }`；测试环境通过配置项可调高或按需开启验证。
- **统一安全响应头（`apps/api/src/control-plane/http.ts`）**：
  - 所有 API 响应默认附加 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`。
- **单账号活跃会话上限与会话管理**：
  - 新增契约（`packages/protocol/src/rpc.ts`）：
    - `account.listSessions` → 返回 `{ id, createdAt, expiresAt, userAgent, ipAddress, current: boolean }[]`（**严禁返回 `token`**）；
    - `account.revokeSession({ sessionId })`；
    - `account.revokeOtherSessions({})`。
  - 每次创建新会话时若当前账号活跃会话超过上限（默认 `10`，可配），淘汰最旧会话；所有会话吊销操作写入 `category=security_audit`。

### 2.2 账号自助：修改密码、应用内删除账号与可选重置密码（`apps/api` + `apps/web` + `apps/desktop` + `apps/mobile`）

- **修改密码（`account.changePassword` 或 Better Auth 原生 `/api/auth/change-password`）**：
  - 校验原密码正确且新密码 `>= 12` 位，支持勾选 `revokeOtherSessions: true`。
- **应用内删除账号（满足 Google Play / Apple App Store 硬性审核要求）**：
  - 新增 `account.delete`：邮箱密码账号必须校验当前密码 + 显式确认字段 `confirm: "DELETE"`；
  - 单事务 + 事后存储清理：吊销全部 `sessions`、吊销并断开在线 `runners`、清理 `push_tokens` / `runner_tokens`、清理关联存储文件与用户记录，写入脱敏 `category=security_audit`（仅记 `user_id`）。
  - Web / Desktop Settings 页与 Mobile Settings 页均提供入口与清晰二次确认弹窗。
- **可选轻量忘记 / 重置密码（`apps/api/src/auth/email.ts`）**：
  - 定义极薄 `EmailAdapter` 接口（默认提供 Resend HTTPS API 实现，配置 `RESEND_API_KEY` + `KIPIVO_EMAIL_FROM` 时启用；**未配置时自动隐藏忘记密码入口，零外部依赖**）。
  - `GET /api/auth/providers` 增加 `passwordReset: boolean`；新增 `apps/web/src/routes/(auth)/forgot-password.tsx` 与 `reset-password.tsx`，接入 Better Auth 原生密码重置流。

### 2.3 中英双语公开合规页与 Web SSR 完整 SEO（`apps/web` + `packages/i18n`）

- 在 `apps/web/src/routes/(docs)/` 新增：
  - `$lang_.privacy.tsx`（`/$lang/privacy`，中英双语隐私政策）
  - `$lang_.terms.tsx`（`/$lang/terms`，中英双语服务条款）
  - 充实 `$lang_.docs.tsx` 为「3 分钟快速开始指南」（Web 注册 → Desktop/CLI `login` & `link` → 派第一个任务 → Android APK 安装）。
- 补齐 SSR SEO 与分享元数据：
  - 新增 `/robots.txt`（屏蔽 `/workspaces/*`、`/sign-in`、`/desktop-sign-in`、`/mobile-sign-in`、`/forgot-password`、`/reset-password`、`/api/*`）与 `/sitemap.xml`（列出全部中英公开页）；
  - 公开页 `<head>` 补齐 `canonical`、`alternate hreflang`（`en` / `zh` / `x-default`）及 `og:title` / `og:description` / `og:image`。
- Nitro 缓存与首屏体验：
  - 在 `apps/web/vite.config.ts` 的 Nitro `routeRules` 中，为公开页（`/en`、`/zh`、`/*/docs`、`/*/privacy`、`/*/terms`）配 `Cache-Control: public, max-age=300, stale-while-revalidate=86400`，认证页与工作台保持 `no-store`；
  - 在 `(workbench)` 路由做轻量 SSR 会话预检（仅基于请求 Cookie，不把业务搬进 Web 服务端），减少已登录刷新时的首屏闪烁。
- 在落地页与登录页底部提供 Privacy / Terms 链接，确保公开页零 `@kipivo/blocks` / `@kipivo/client` 引用。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - Redis 限流触发 `429`（含 `Retry-After`）与窗口恢复；
   - `account.listSessions` 不含 `token`、吊销单会话与全部其他会话、超过 10 个活跃会话自动淘汰最旧；
   - 修改密码（原密码错误与短密码被拒）、删除账号（会话立即失效、`push_tokens` / `runner_tokens` 与存储对象清理）；
   - 忘记/重置密码在注入 mock `EmailAdapter` 时完整走通，未配置时 `passwordReset: false` 且不影响启动。
2. `apps/web/test/build-output.test.ts` 扩展验证：`/robots.txt`、`/sitemap.xml`、`/en/privacy`、`/zh/terms` 返回 `200`、正确 `<html lang>`、`hreflang` 与公开页缓存头。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
4. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 Android Metro 导出通过。
5. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
