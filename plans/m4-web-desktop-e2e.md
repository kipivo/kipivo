# M4：`apps/web`、黄金主链路 E2E 与 `apps/desktop`（Tauri 2 薄壳）

> 前置条件：M3 已完成且 `bun run check` 全绿。上游权威规范：[PLAN.md](../PLAN.md)、[AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)。
> **建议执行顺序**：先落地 `apps/web` → 用 `tests/e2e` 护住主链路并接入 CI → 再补 `apps/api` Desktop 登录增量并落地 `apps/desktop`。

## 1. 目标

落地浏览器工作台，用真实 `kipivod` + `MockExecutor` 驱动的 Playwright 黄金主链路 E2E 锁住端到端稳定性，随后落地轻量原生感 Tauri 2 桌面薄壳（与 Web 共享同一套 `packages/blocks`）。

## 2. 交付清单

### 2.1 `apps/web`

- React + Vite + TanStack Router。
- 极简落地/登录页（GitHub OAuth；非生产环境提供 Dev Login 入口）。
- 浏览器 `HostProvider` 实现（注入浏览器 `fetch`、Cookie 鉴权、窗口 `visibilitychange` 回前台刷新回调）。
- 完整工作台路由：项目/任务列表、任务详情页（组装 `CommandBar`、`AgentTimeline`、`DiffReviewPane`）、Runner 管理页（展示 Redis 在线状态、最后在线时间、已绑定项目列表、`runner_token` 一键吊销）。
- 确保 `apps/web` 构建产物零 `apps/ladle` / Story CSS 污染。

### 2.2 `tests/e2e`（Playwright 黄金主链路）

- 使用 **Dev Login + 真实 `kipivod` + `MockExecutor`**（不另写 TS 假 runner，确保覆盖真实 Rust↔TS 协议与 Git Worktree 流程）。
- 实现 3 条高稳定性黄金用例并接入 `.github/workflows/ci.yml`：
  1. 登录 → 进入工作台 → 看到在线 runner 与绑定项目。
  2. 派活 → 时间线实时收到事件流 → 进入 `awaiting_review`。
  3. 查看 Diff 与自动检查结果 → 带反馈打回 → 第二轮子 run 完成 → 批准 → `squash` 合并完成并进入 `merged`。

### 2.3 `apps/api` 增量（Desktop 登录与 CORS）

- 实现 Desktop PKCE Deep Link 登录端点（`PLAN.md` §3.3）：
  - 接收 `code_challenge` + `state`，Web 登录完成后生成绑定 challenge 的一次性 code（≤60s、单次有效，存 `verifications`），跳转 `kipivo://auth/callback?code=…&state=…`。
  - 提供 code + `code_verifier` 换取 bearer session 的接口。
- CORS 配置放行 Tauri origin（开发与生产 origin）。

### 2.4 `apps/desktop`（Tauri 2 薄壳）

- 独立 `apps/desktop/src-tauri/Cargo.toml`（被根 `Cargo.toml` 排除，不维护独立业务 SQLite）。
- 原生壳能力：
  - Overlay Titlebar、系统托盘（显示 `kipivod` 状态）、全局快捷键。
  - Deep Link (`kipivo://auth/callback`) PKCE 登录流程，bearer session 存系统钥匙串。
  - 托管拉起本机 `kipivod`：启动时优先探测 `~/.kipivo/daemon.lock` 复用已有守护进程；若本机尚无 `~/.kipivo/credentials`，登录后调用 `runners.register` 签发 `runner_token` 写入 `~/.kipivo/credentials`（0600）再拉起。
- 前端为纯静态 Vite SPA，注入桌面 `HostProvider`（Bearer 鉴权 + Tauri 原生能力），组装同一套 `packages/blocks`。

## 3. 验收标准

1. `apps/web` 生产构建通过，且构建产物零 Story CSS 污染。
2. `tests/e2e` 3 条黄金主链路在本地与 CI 稳定通过。
3. `apps/desktop` 前端构建通过，且 `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
4. 本地手动验收全链路：Desktop 登录 → 自动签发凭证/拉起或复用 `kipivod` → 派活 → 实时时间线 → Diff 审核 → 合并。
5. `bun run check` 全绿。
