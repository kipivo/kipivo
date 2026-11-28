# M14：设计系统 (`DESIGN.md`)、UI 视觉精修与生产分发

> 前置条件：M6–M13 核心信息架构与能力全部稳定落地且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **约束红线**：
>
> - Web 公开官网与文档页（`landing.tsx`、`(marketing)`、`(docs)`）严禁引用 `@kipivo/blocks` 与 `@kipivo/client`，保持最小首屏包体与完整 SEO。
> - Desktop 自动更新必须校验签名，不允许明文 HTTP 下载更新包。

## 1. 目标

在三栏 Bot 工作台信息架构彻底定型后，集中完成一次系统级的视觉与交互打磨，并补齐面向自托管与真实用户的生产可观测性、一键部署与桌面端分发闭环。

## 2. 交付清单

### 2.1 设计系统与三端 UI 精修

- 编写根目录 `DESIGN.md`：沉淀 Kipivo 的视觉语言（排版层级、密度与留白节奏、亮暗对比度规范、状态语义色、微动效时长与缓动、空态与错误态文案原则）。
- **Web / Desktop 工作台精修**：
  - 落实“表面平静、底层严谨”：清理冗余装饰与重复说明文字，统一三栏（Bot/Activity 列表 → 对话流 → Proof-of-Work 抽屉）的响应式折叠与键盘快捷键体验；
  - 完善公开官网与文档页（`(marketing)` / `(docs)`），结合 M10 Paraglide 实现完整中英 SEO 路由与极简包体。
- **Mobile 原生手感打磨**：在 iOS 进一步打磨 `@expo/ui` 原生导航、触觉反馈与审批交互细节，确保 Android fallback 同样清爽一致。

### 2.2 生产可观测性与自托管部署

- `apps/api`：
  - 新增 `GET /healthz`（检查 PostgreSQL 与 Redis 连通性）与 `GET /readyz`；
  - 统一结构化 JSON 日志（含 `request_id`、`workspace_id`、`run_id`）与关键安全操作审计日志（登录、审批通过/拒绝、runner 注册/吊销、密钥变更）。
- 新增生产部署资产：
  - `apps/api/Dockerfile` 与 `apps/web/Dockerfile`（多阶段轻量构建）；
  - `docker-compose.prod.yml` 与 `.env.example`（完整自托管一键启动指南）。

### 2.3 Desktop 多环境配置与自动更新

- `apps/desktop`：
  - 未登录页支持用户配置自定义自托管控制面 URL（校验非 loopback 必须 HTTPS，持久化到本地配置，不再仅依赖编译期 `KIPIVO_DESKTOP_API_URL`）；
  - 集成 Tauri 签名自动更新器（`tauri-plugin-updater`）与 GitHub Releases 打包工作流（macOS DMG / Windows / Linux）。

## 3. 验收标准

1. `apps/api` 单测覆盖 `/healthz` 正常与依赖不可用返回 503、安全操作审计日志输出。
2. `apps/web` 生产构建通过且 `(marketing)` / `(docs)` 路由零 `blocks` / `client` / Story CSS 泄漏。
3. `docker compose -f docker-compose.prod.yml config` 校验通过。
4. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
5. `bun run check`、`bunx turbo run typecheck build`、`bun run scripts/smoke-runner.ts`、`bun run test:e2e` 全部全绿。
