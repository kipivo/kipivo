# M9：云端持久 Sandbox Computer 与浏览器人工接管

> 前置条件：M8 已合入 `main` 且 `bun run check` 全绿。

## 1. 目标

激活数据模型中预留的 `runners.kind = 'sandbox'`，为 Bot 提供 24/7 在线的持久化云端电脑（Shell + 浏览器），让用户在不挂本机电脑时也能随时在手机/IM 派活、执行定时巡检，并在遇到登录/CAPTCHA/支付时安全人工接管屏幕。

## 2. 交付清单

### 2.1 云端 Sandbox 节点（`infra/sandbox/` + `crates/runner`）

- 提供标准容器镜像（`infra/sandbox/Dockerfile`）：内置 `kipivo` 二进制、Git、常用运行时与受控无头/可视浏览器环境，通过同一个 `/ws/runner` 协议反连 `apps/api` 并上报 `kind: 'sandbox'`。
- 在 `apps/api` 增加 provider-neutral 的 `SandboxProvider` 接口（首期实现本地 Docker 适配器用于开发测试，并预留 E2B / Fly Machines 等云端适配器）：
  - 支持按需懒启动、空闲休眠挂起与工作区卷持久化；
  - 区分共享工作区（Team Computer）与私有隔离（Private Computer）。

### 2.2 浏览器屏幕查看与人工接管（Human Takeover）

- 当 Bot 在云端浏览器遇到登录、CAPTCHA、Passkey 或支付页面时，发出 `kind: 'human_takeover'` 的非阻塞审批/求助卡片并推送手机。
- 用户打开实时屏幕流接管控制权时，通过单写者租约（lease）拒绝 Bot 并发操作屏幕；用户点击“交还控制”或超时失活后，Bot 重新观测当前页面状态再继续执行。

## 3. 验收标准

1. 使用本地 Docker `SandboxProvider` 跑通无 UI 冒烟：懒启动 `sandbox` runner → WS 反连上线 → 派活执行并上报 Diff/检查 → 空闲挂起。
2. 单测覆盖屏幕接管租约互斥（人工接管期间拒绝 Bot 操作）与租约超时自动归还。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
