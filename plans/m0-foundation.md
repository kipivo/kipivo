# M0：仓库基座、工具链、CI 与规范文档

> 上游架构权威来源：[PLAN.md](../PLAN.md)。本任务只做 M0，**严禁提前创建 `packages/*`、`apps/*`、`scripts/*` 或 `tests/*` 中的任何业务代码**。

## 1. 目标

初始化全新 Monorepo 骨架、根目录 JS/TS 与 Rust 工具链配置、本地 Docker 依赖、GitHub Actions CI 以及面向后续开发的工程规范与架构文档。

## 2. 交付清单

### 2.1 根目录 JS/TS 工具链与配置

- `package.json`
  - 使用 Bun workspaces（`workspaces.packages = ["packages/*", "apps/*"]`）与 `workspaces.catalog` 锁定稳定版工具依赖（`typescript`、`turbo`、`oxlint`、`oxfmt`、`lefthook` 等）。
  - 设置 `private: true` 与 `packageManager`（与当前环境 `bun --version` 一致）。
  - 根目录 `scripts`：
    - `dev`: `turbo run dev`
    - `build`: `turbo run build`
    - `lint`: `oxlint`
    - `format`: `oxfmt`
    - `format:check`: `oxfmt --check`
    - `typecheck`: `turbo run typecheck`
    - `test`: `turbo run test`
    - `check`: `bun run format:check && bun run lint && bun run typecheck && bun run test && cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace`
  - 确保在尚无 `packages/*` 与 `apps/*` 源码时，`oxlint`、`oxfmt --check`、`turbo run typecheck`、`turbo run test` 均能干净退出码 `0`。
- `tsconfig.base.json`
  - 严格模式（`strict: true`、`noUncheckedIndexedAccess: true`、`module: "ESNext"`、`moduleResolution: "Bundler"`、`target: "ES2022"`、`skipLibCheck: true`）。
- `turbo.json`
  - 仅管理 `dev`（`persistent: true`, `cache: false`）、`build`、`typecheck`、`test` 四个任务。
- `oxlint` 与 `oxfmt` 配置文件（按当前安装版本对应的标准配置文件名）
  - 忽略 `target/`、`node_modules/`、`dist/`、`.turbo/`、`bun.lock`、`Cargo.lock`。
- `lefthook.yml`
  - `pre-commit` 仅对 staged 文件执行：
    - TS/JS/JSON：`oxlint` + `oxfmt --check`
    - Rust（`*.rs`）：`cargo fmt --all -- --check`
- `.gitignore`
  - 覆盖 Bun/Node（`node_modules/`、`.turbo/`、`dist/`）、Rust（`target/`）、环境变量（`.env`、`.env.local`）、系统文件（`.DS_Store`）、测试产物（`playwright-report/`、`test-results/`）。

### 2.2 Rust Workspace 骨架

- 根目录 `Cargo.toml`
  - `[workspace]`：`resolver = "2"`，`members = ["crates/runner", "crates/cli"]`，**显式配置** `exclude = ["apps/desktop/src-tauri"]`。
  - 配置 `[workspace.package]` 与统一 `[workspace.lints]`。
- `crates/runner`
  - `Cargo.toml`（包名 `kipivo-runner`）+ `src/lib.rs`：导出最小占位函数并附带 1 个 `#[test]` 单元测试，保证 `cargo test --workspace` 有真实用例通过。
- `crates/cli`
  - `Cargo.toml`（包名 `kipivo-cli`，二进制名 `kipivo`，path 依赖 `kipivo-runner`）+ `src/main.rs`：最小可运行入口（打印版本/占位信息），无 clippy warning。

### 2.3 本地基础设施与 CI

- `docker-compose.yml`
  - `postgres`：`postgres:17-alpine`，端口 `5432`，默认开发凭证 `kipivo/kipivo`，库名 `kipivo`，带 `pg_isready` healthcheck 与命名 volume。
  - `redis`：`redis:7-alpine`，端口 `6379`，带 `redis-cli ping` healthcheck。
- `.github/workflows/ci.yml`
  - 触发：`push`（`main`）和 `pull_request`。
  - 安装 Bun + Rust（含 `rustfmt`、`clippy`），配置 Bun 与 Cargo 缓存。
  - 执行 `bun install --frozen-lockfile` 与 `bun run check`。
  - 注释中预留 PostgreSQL 17 / Redis 7 service 配置位置（供 M1 启用）。

### 2.4 工程规范与架构文档

- `AGENTS.md`（简洁、硬约束、可直接执行）：
  1. **包数量红线**：`packages/` 固定 5 个包（`protocol`、`client`、`i18n`、`ui`、`blocks`），严禁新增微包；`apps/api` 内聚 DB/Auth/Redis，不拆包；根 `Cargo.toml` 排除 `apps/desktop/src-tauri`。
  2. **平台隔离红线**：`packages/protocol` 与 `packages/client` 严禁依赖 Node/Bun/DOM 专属 API（`client` 只依赖宿主注入的 `fetch`，禁用 `EventSource`）；`packages/ui` 纯 Web（内聚 Tailwind v4 `@theme` tokens），`apps/mobile` 禁止依赖 `packages/ui`；`packages/blocks` 通过 `HostProvider` 注入平台能力，零 `if (isDesktop)` 硬编码。
  3. **Rust 编码约束**：无 `napi-rs`；业务代码优先 `String` / `Arc` / `.clone()`，避免复杂生命周期；模型 / Agent 厂商名只允许出现在 executor 适配器内。
  4. **协议与状态机红线**：所有 `runs` 状态转移只能通过 `apps/api` 统一的 `transitionRun()` 条件更新完成；修改任何 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json`，且 TS（Zod）与 Rust（serde）双向测试同时通过。
  5. **本机安全边界（`PLAN.md` §3.4）**：`run.start` 严禁携带命令、环境变量或路径；检查命令从 `base_sha` 读取 `.kipivo.toml`；`local_path` 只能由 runner 本机解析并校验 remote；worktree 置于 `~/.kipivo/worktrees/`；执行器环境变量走白名单，绝不传入 `runner_token`。
  6. **质量门禁红线**：`bun run check` 只能增强、不能削弱。
- `ARCHITECTURE.md`
  - 从 `PLAN.md` 提炼为长期架构文档（不含里程碑计划与变更日志），包含：Monorepo 依赖方向图、数据模型与职责边界、完整 `runs` 状态转移表与规则、三条通信链路、本机安全边界与 `squash` 合并规则、本地 runner 向云端 sandbox 的演进说明。

## 3. 验收标准

1. `bun install` 成功并生成 `bun.lock`
2. `cargo test --workspace` 生成 `Cargo.lock` 且占位单测通过
3. `bun run check` 完整执行且退出码为 `0`
4. `docker compose config` 校验 `docker-compose.yml` 语法合法
5. `git status` 干净清晰，无多余临时文件
