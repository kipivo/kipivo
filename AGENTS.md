# Kipivo 工程约束

## 常用命令

- 首次准备：`bun install --frozen-lockfile`、`docker compose up -d --wait`、`bun run db:migrate`。
- 本地开发：`KIPIVO_DEV_LOGIN=1 bun run dev`。
- 质量门禁：`bun run check`，依赖本机 PostgreSQL 和 Redis。
- 无 UI 冒烟：`bun run scripts/smoke-runner.ts`。Web 黄金链路：`bun run test:e2e`。
- 修改 Drizzle schema 后用 `bun --filter @kipivo/db db:generate` 生成迁移，不手写迁移快照。

## 任务流程

- 动手前读对应的 `plans/` 文件、[ARCHITECTURE.md](ARCHITECTURE.md) 和本文件。
- 提交前 `bun run check` 必须全绿。`check` 只能增强，禁止删除、跳过或放宽已有测试和检查。
- 提交信息采用 Conventional Commits，例如 `fix(api): handle expired sessions`，由 Lefthook 的 `commit-msg` 校验。
- 与 ARCHITECTURE.md 不一致的决定，先改 ARCHITECTURE.md 并写明原因，再改代码。
- 自动化测试禁止调用真实模型或真实 agent，一律使用 mock 执行器和录制的输出。真实 agent 只用于手动验收。

## 结构与依赖

- 新增共享包必须有**至少两个真实使用方**（或具备明确的依赖/体量隔离需求），并先在 [ARCHITECTURE.md](ARCHITECTURE.md) 写明所属层级与理由。按三层管理边界：
  - **纯平台无关层**（`protocol`、`client`、`i18n` 及后续纯逻辑/解析包）：零 Node、Bun、DOM 专属 API，三端与 API 通用。
  - **Web 专属渲染层**（`ui`、`blocks` 及后续重型 Web 渲染包如 `diff`、`chat`、`computer`）：仅面向 Web/Desktop，`apps/mobile` 禁止引用。
  - **服务端基础层**：`db` 承载 Bun SQL 连接工厂、Drizzle schema 和迁移，仅供 API 与服务端工具使用。`env` 提供无运行时依赖的 Zod 配置解析函数，场景 schema 归各自的 workspace 管理。Auth、RBAC、Redis、业务查询、事务编排、Bot、Routines、Memory 和 IM Channels 内聚在 `apps/api`。根 Cargo workspace 仅包含 runner 和 CLI，显式排除 `apps/desktop/src-tauri`。
- 依赖方向以 ARCHITECTURE.md 的依赖图为准，以下规则由 [.oxlintrc.json](.oxlintrc.json) 强制：
  - `protocol` 和 `client` 禁止使用 Node、Bun 或 DOM 专属 API，也不引用 `ui`、`blocks`、`i18n`。`client` 只使用宿主注入的 `fetch`，禁止使用 `EventSource`。
  - `ui` 只面向 Web，不引用其他 `@kipivo` 包。Tailwind v4 `@theme` tokens 留在 `ui` 内。
  - Web 和 Desktop 优先复用 `@kipivo/ui` 的 shadcn 组件。下拉选择使用 `Select` 或 `DropdownMenu`，禁止使用 HTML `<select>`。
  - `blocks` 通过 `HostProvider` 获得平台能力，不引用 Tauri、Expo 或 React Native，也不写 `if (isDesktop)` 这类平台分支。
  - `apps/mobile` 不引用 `ui` 和 `blocks`。
  - Web 公开页（`landing.tsx`、`(marketing)`、`(docs)`、`(auth)` 路由分组）不引用 `blocks` 和 `client`，避免访客下载控制台代码。
  - `docs` 是独立静态文档站（`docs.kipivo.com`，TanStack Start + Fumadocs SSG），不引用 `blocks`、`client`、`protocol` 或 `apps/api`。
- 路由文件只做参数解析和组件装配，业务逻辑放在 `blocks`。Web 与 Desktop 的 `(console)` 路由文件保持一一对应，入口为 `/console`，工作区页面使用 `/console/workspaces/$workspaceId/...`。历史工作区书签和通知链接由兼容路由重定向。
- 前端应用（`apps/web`、`apps/desktop` 及类似前端 app）的 `src/` 按职责分层组织，避免把大量业务文件平铺在 `src/` 根目录：
  - `src/routes/`：纯路由参数解析、loader 与组件装配；
  - `src/layouts/`：应用外壳、文档框架与页面级布局（如 `Document`、`AppShell`、公开页/登录页布局）；
  - `src/components/`：跨 feature 复用的应用内通用组件（如语言切换页脚等）；
  - `src/features/<domain>/`：按领域内聚的页面区块与宿主适配逻辑（如 `marketing/`、`auth/`、`console/`、`ops/`、`runner/` 等），调整目录时同步保持 `.oxlintrc.json` 中的公开页包体隔离规则有效；
  - `src/` 根目录仅保留路由树、入口、全局样式、环境配置与运行时胶水文件（如 `router.tsx`、`routeTree.gen.ts`、`app.css`、`env*.ts`、`locale.ts`、`nitro-*.ts`）。
- 单个文件超过约 400 行时，按职责拆分。这条是指导，不进 `check`。

## 代码约束

- 在运行时入口或 `env.ts` 读取服务进程的环境变量。业务模块接收解析后的配置，配置错误仅报告变量名。Web 服务端配置通过 server-only 入口读取，公开变量仍通过各平台显式字段读取。
- Rust 禁用 `napi-rs`。业务代码优先使用 `String`、`Arc` 和 `.clone()`，避免复杂生命周期。模型或 Agent 厂商名只允许出现在 executor 适配器中。
- 所有 `runs` 状态转移都走 `apps/api` 的 `transitionRun()`，用 `WHERE status = :from` 条件更新。
- 修改任意 Runner WS 消息时，同步更新 `packages/protocol/fixtures/ws-messages.json`，并确保 TS（Zod）校验和 Rust（serde）双向测试通过。
- 控制面的周期任务不得随连接数线性增长。指令下发按需唤醒；全局维护任务低频运行，同一时间只在一个实例上执行。

## 本机安全边界

完整规则见 [本机安全边界与合并](architecture/local-security-and-merge.md#本机安全边界与合并)。

- `run.start` 只允许协议表所列字段，禁止携带命令、环境变量或路径。服务端下发的消息禁止新增可执行字段。
- 检查配置必须从 `base_sha` 读取 `.kipivo.toml`。
- `local_path` 只能由 runner 解析本机配置，并在执行前校验目录存在、Git remote 与 `projects.repo_url` 一致。
- Worktree 放在 `~/.kipivo/worktrees/`。
- 为 run 和单项检查分别设置超时，超时终止整个进程组，并截断输出。
- Executor 环境变量遵循白名单，禁止传入 `runner_token`。
