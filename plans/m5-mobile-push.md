# M5：`apps/mobile`（Expo）与推送通知

> 前置条件：M4 已完成且 `bun run check` 全绿。上游权威规范：[PLAN.md](../PLAN.md)、[AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：`apps/mobile` 复用 `protocol` / `client` / `i18n`，**严禁依赖 `packages/ui` 或 `packages/blocks`**；推送失败只记日志，不引入独立队列。

## 1. 目标

落地面向“派任务、收通知、看摘要/Diff、一键审批/打回”的移动端原生体验，并在 `apps/api` 补齐基于 Expo Push 的状态推送通知。

## 2. 交付清单

### 2.1 `apps/api` 增量（推送）

- 新增第 9 张业务表 `push_tokens`（`id`, `user_id`, `platform`, `token`, `created_at`，应用层 UUIDv7）及 Drizzle 迁移。
- 新增 oRPC procedure：注册 / 注销当前用户的 `push_token`（幂等 upsert）。
- 在 `transitionRun()` 进入 `awaiting_review` 或 `failed` 时，直接调用 Expo Push API 向对应用户已注册设备发送通知（携带 `task_id` / `run_id` 深链信息）；调用失败仅记录结构化日志，不阻塞状态转移、不引入任务队列。
- 补充单测覆盖 `push_tokens` 注册与推送触发（mock HTTP）。

### 2.2 `apps/mobile`

- 锁定稳定 Expo SDK 版本，配置 Metro 正确解析 Monorepo JIT 源码包（`packages/protocol`、`packages/client`、`packages/i18n`）。
- 路由与鉴权：
  - Expo Router。
  - `@better-auth/expo` 完成浏览器登录 + deep link 回跳，会话凭证存 `expo-secure-store`。
- 数据与实时同步：
  - 复用 `packages/client`，注入 `expo/fetch` 与 Bearer 鉴权，走统一的 fetch 流 SSE 失效监听；App 回到前台（`AppState`）自动刷新活跃查询。
- 主题与 UI：
  - 极简本地 `theme.ts`（走原生系统语义色 + 品牌主色/状态色）。
  - iOS 优先渐进使用 `@expo/ui` 原生控件（表单、审批按钮等），并提供稳定 React Native 组件 fallback。
- 核心页面：
  - 项目 / 任务列表（含在线 runner 状态）。
  - 任务 / Run 详情页：实时步骤进度、自动检查徽章、Diff 摘要与文件变更视图。
  - 一键批准（绑定 `head_sha`，Diff 截断时弹出二次确认）与带反馈打回。
  - 推送权限申请、`push_token` 上报与点击推送直达对应 Run 详情页。

## 3. 验收标准

1. `apps/mobile` TypeScript 类型检查通过，`npx expo-doctor` 通过，且确认未引入 `packages/ui` / `packages/blocks`。
2. `apps/api` 推送相关单测通过。
3. 真机（dev build）手动验收：派活或触发 run → 收到推送通知 → 点击打开对应 Run → 查看 Diff 摘要并一键批准。
4. 全仓库 `bun run check` 全绿。
