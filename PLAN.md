# Kipivo 重做完整架构与执行计划

> 目标：在全新空仓库中，彻底抛开 `kipivo-legacy` 的历史包袱，以 **“Proof-of-Work 核心闭环优先、极度克制的 Monorepo 边界、本地与云端统一架构”** 为原则，分 6 个可验证里程碑（M0–M5）推进开发。

---

## 0. 本版相对上一稿的修正

| #   | 修正                                                                                                                                                                                        | 位置       |
| :-- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------- |
| 1   | `runs` 补 `base_sha / head_sha / error_code / parent_run_id / feedback`；批准绑定 `head_sha`；打回 = 带反馈生成子 run                                                                       | §3.1、§3.2 |
| 2   | 状态机改为完整转移表；新增 `cancelling`；合并冲突退回 `awaiting_review`；删除 `run.discard`（终态自动清理 worktree）；`desired_action` 由中间态 `cancelling` / `merging` 表达，不再单独存列 | §3.2       |
| 3   | 新增本机安全边界：`run.start` 不带命令 / 环境变量 / 路径；检查命令来自仓库内 `.kipivo.toml`（从 `base_sha` 读取）；`local_path` 只能由 runner 写入并校验                                    | §3.4       |
| 4   | `client` 实时传输只依赖注入的 `fetch`（fetch 流解析 SSE），不用 `EventSource`，三端同一条路径                                                                                               | §1、§3.3   |
| 5   | Runner 协议补 `hello / welcome / ack`、本地 spool 续传；派发与意图补发都由 DB 状态驱动                                                                                                      | §3.3       |
| 6   | Device Flow 挪到 M1（M2 的 `kipivo login` 依赖它）；M4 只补 Desktop deep link 登录                                                                                                          | §4         |
| 7   | Diff 被截断时批准需显式确认                                                                                                                                                                 | §3.2、M3   |
| 8   | 合并只做 `squash` 一种，写清目标与前置条件                                                                                                                                                  | §3.4       |
| 9   | 写清 Desktop 登录协议；Mobile 用 `@better-auth/expo`；不做 PAT；认证表数量不作为红线                                                                                                        | §3.1、§3.3 |
| 10  | 保留 PostgreSQL 17，UUIDv7 在应用层生成（`Bun.randomUUIDv7()`，Better Auth 同步配置）                                                                                                       | §1、§3.1   |
| 11  | M0 定义 `bun run check` 并建 CI                                                                                                                                                             | M0         |
| 12  | E2E 挪到 M4；Mock Runner = 真实 `kipivod` + `MockExecutor`                                                                                                                                  | §1、M4     |
| 13  | M5 补推送：`push_tokens` 表 + Expo Push                                                                                                                                                     | M5         |
| 14  | 新增 `runners.register`，Desktop 借此给托管的 `kipivod` 签发凭证                                                                                                                            | M1、M4     |
| 15  | 在线状态以 Redis TTL 为准，`last_seen_at` 只在连接 / 断开时写                                                                                                                               | §3.3       |
| 16  | Lefthook 加 `cargo fmt --check`；厂商名只出现在 executor 适配器；CLI 新增 `kipivo link`                                                                                                     | M0、M2     |

---

## 1. 技术栈与架构定稿

| 层级                         | 选型                                                                                | 关键约束                                                                                                                                                                                                                                                     |
| :--------------------------- | :---------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **根目录工具链**             | `Bun` + `Turbo` + `Oxlint` + `Oxfmt` + `Lefthook`                                   | `turbo.json` 仅管 `dev / build / typecheck / test`；根脚本 `bun run check` 串联 TS 与 Rust 全部检查，M0 起进 CI；**不自研** `kpdev` 和 CI Planner；全部锁定稳定版依赖                                                                                        |
| **控制面 (`apps/api`)**      | `Bun` + `Hono` + `oRPC` + `Drizzle ORM` + `Better Auth` + `PostgreSQL 17` + `Redis` | 仅暴露 `/rpc` + 无内容实时失效 SSE + Runner WS 反连入口；**不做** REST/OpenAPI 双写、RBAC、Admin 后台、Setup 向导、独立邮件队列；DB/Auth/Redis 代码留在 `apps/api/src/`，不拆微包；主键 UUIDv7 在应用层生成                                                  |
| **本机引擎 (`crates/`)**     | `Rust`（`crates/runner` + `crates/cli`）                                            | 编译为单一静态二进制 `kipivo`（CLI + 常驻守护进程 `kipivod`）；**无 `napi-rs` `.node` 胶水**；根 `Cargo.toml` **显式排除** `apps/desktop/src-tauri`；业务代码优先 `String`/`Arc`/`.clone()`，避免复杂生命周期；模型 / Agent 厂商名只出现在 executor 适配器内 |
| **共享前端包 (`packages/`)** | 固定 **5 个包**：`protocol`、`client`、`i18n`、`ui`、`blocks`                       | 严格单向依赖，JIT 源码直引；`tokens` 直接内聚在 `packages/ui`（Tailwind v4 `@theme`）；`protocol` 与 `client` 严禁依赖 Node/Bun/DOM 专属 API（`client` 只依赖宿主注入的 `fetch`）；`blocks` 通过 `HostProvider` 注入平台能力，零 `if (isDesktop)` 硬编码     |
| **Web (`apps/web`)**         | React + Vite + TanStack Router                                                      | 承载官网/云端登录/浏览器控制台，组装 `packages/blocks`                                                                                                                                                                                                       |
| **Desktop (`apps/desktop`)** | `Tauri 2` 薄壳 + 纯 Vite SPA                                                        | 仅管窗口/Overlay Titlebar/托盘/快捷键/Deep Link 登录/探测复用或托管拉起本机 `kipivod`，组装同一套 `packages/blocks`，**不维护独立业务 SQLite**                                                                                                               |
| **Mobile (`apps/mobile`)**   | `Expo` (Expo Router) + 渐进 `@expo/ui`                                              | 复用 `protocol / client / i18n`，**不依赖 `packages/ui`**（走原生系统语义色 + 极简本地品牌/状态色表）；iOS 优先渐进使用 `@expo/ui`（带稳定 RN fallback）；聚焦“派任务、收通知、看摘要/Diff、一键审批”                                                        |
| **测试策略**                 | `cargo test` + `bun test` + 跨语言 JSON Fixture + 极简 `tests/e2e` (Playwright)     | 3~5 条 Web 黄金主链路 E2E，使用 **Dev Login + 真实 `kipivod` + `MockExecutor`**（不另写 TS 假 runner，保证覆盖 Rust↔TS 协议）；M4 起默认 CI 跑，不阻塞本地日常开发；0→1 阶段不做桌面/移动端自动化 E2E                                                        |

---

## 2. 目标仓库目录树

```text
kipivo/
├── AGENTS.md                      # 工程红线（包数量、Rust/TS 编码约束、跨语言契约、本机安全边界）
├── ARCHITECTURE.md                # 架构边界、runs 状态转移表、通信协议与演进说明
├── PLAN.md                        # 本文件
├── plans/                         # M0–M5 分阶段独立执行任务书
│   ├── m0-foundation.md
│   ├── m1-api-protocol.md
│   ├── m2-rust-runner.md
│   ├── m3-frontend-shared.md
│   ├── m4-web-desktop-e2e.md
│   └── m5-mobile-push.md
├── Cargo.toml                     # Rust workspace（仅 crates/runner、crates/cli；exclude apps/desktop/src-tauri）
├── package.json                   # Bun workspaces + catalog（稳定版）+ check 脚本
├── turbo.json                     # dev / build / typecheck / test
├── lefthook.yml                   # pre-commit 仅对 staged 文件跑 oxlint + oxfmt + cargo fmt --check
├── docker-compose.yml             # 本地一键拉起 PostgreSQL 17 + Redis 7
├── .github/workflows/ci.yml       # M0 起：check；M2 起：冒烟脚本；M4 起：E2E
├── scripts/
│   └── smoke-runner.ts            # M2 固化的无 UI 端到端冒烟脚本（临时仓库 → Worktree → Diff → 打回 → 合并）
├── crates/
│   ├── runner/                    # Worktree 隔离、AgentExecutor、检查与 Diff、WS 反连客户端、事件 spool、单实例锁
│   └── cli/                       # 单二进制入口：`kipivo login / link / daemon / status`
├── packages/
│   ├── protocol/                  # 唯一 TS 契约（oRPC contract + Zod Schema + 错误码 + runs 转移表 + Runner WS 协议 + fixtures/ws-messages.json）
│   ├── client/                    # 平台无关 SDK + 基于注入 fetch 的 SSE 失效监听 + TanStack Query Hooks
│   ├── i18n/                      # Lingui 多语言配置、三端文案与后端错误码映射（默认只写源语言）
│   ├── ui/                        # Tailwind v4 (@theme Design Tokens) + Base UI + shadcn 原子组件（纯 Web，统一 size 高度）
│   └── blocks/                    # 共享控制台区块（CommandBar / AgentTimeline / DiffReviewPane + HostProvider）
├── apps/
│   ├── api/                       # 控制面：Hono + oRPC + Drizzle + Better Auth + Postgres + Redis
│   ├── web/                       # Web 宿主
│   ├── desktop/                   # Tauri 2 薄壳（独立 Cargo.toml）+ 纯 SPA
│   └── mobile/                    # Expo + 渐进 @expo/ui + 极简本地 theme.ts
└── tests/
    └── e2e/                       # 极简 Playwright 黄金主链路（Dev Login + 真实 kipivod + MockExecutor）
```

---

## 3. 核心数据模型与通信协议

### 3.1 PostgreSQL 核心表

所有 UUID 主键均为 UUIDv7，由应用层 `Bun.randomUUIDv7()` 生成；Better Auth 的 ID 生成配置为同一方式。

**极简认证层（Better Auth 生成 + 设备凭证）**

表的数量以 Better Auth 及所用插件的生成结果为准，不作为红线。

1. `users`：基础账号
2. `sessions`：Web / Desktop / Mobile 会话
3. `accounts`：OAuth 绑定（首期 GitHub OAuth；非生产环境开启极简 Dev Login 方便联调与 E2E）
4. `verifications`：OAuth state、Desktop 登录一次性 code 等短期校验数据
5. Device Flow 插件自带的设备码表（如有）
6. `runner_tokens`：本机 `kipivod` 专用设备凭证（`runner_id, token_hash, token_prefix, revoked_at`；只存哈希，明文只显示一次；支持网页一键吊销）

**核心业务层（8 张表，M5 增加第 9 张）**

1. `workspaces`：工作空间（用户首次登录自动创建个人空间）
2. `runners`：执行节点（`id`, `workspace_id`, `name`, `kind: 'local' | 'sandbox'`, `capabilities`（本机可用 executor 列表、最大并发）, `last_seen_at`）
3. `projects`：项目（`id`, `workspace_id`, `name`, `repo_url`, `default_branch`）
4. `runner_project_bindings`：节点与项目本地路径绑定（`(runner_id, project_id)` 唯一键 + `local_path`）。**只能由 runner 写入**（`kipivo link` 用 runner token 调用 `binding.link`），Web 端只读；派发时据此判断哪些 runner 能服务该项目；库中的 `local_path` **仅作 UI 展示**，绝不通过 WS 下发（执行时 runner 只读本机配置）
5. `tasks`：任务需求（`id`, `project_id`, `title`, `prompt`, `status: open | closed`）；进度从最新 run 派生
6. `runs`：一次具体执行（`id`, `task_id`, `parent_run_id`, `runner_id`, `executor`, `model`, `branch`, `base_sha`, `head_sha`, `status`, `feedback`, `summary`, `error_code`, `created_at`, `started_at`, `finished_at`）
   - `parent_run_id` + `feedback`：打回后生成的子 run 记录父 run 与审核反馈
   - `head_sha`：审核与合并的锚点
   - `model`：不透明字符串，由 executor 适配器解释
7. `events`：不可变追加事件流（`(run_id, seq)` 联合主键，服务端 `ON CONFLICT DO NOTHING` 保证重传幂等；`kind`, `payload`）
8. `artifacts`：交付物（Diff Patch、测试/Lint 检查结果、预览元数据；单条文本硬上限 2MB，超限截断并标记 `truncated: true`）
9. `push_tokens`（M5）：`id`, `user_id`, `platform`, `token`, `created_at`

### 3.2 runs 状态机

状态：`queued | dispatching | running | cancelling | awaiting_review | merging | merged | rejected | failed | cancelled`。

| from                      | to                | 触发                                                                                                                                                                                |
| :------------------------ | :---------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queued`                  | `dispatching`     | 服务端向能服务该项目的在线 runner 发出 `run.start`                                                                                                                                  |
| `dispatching`             | `queued`          | runner 未在限定时间内 `run.accepted`，或已断线                                                                                                                                      |
| `dispatching`             | `running`         | runner 回 `run.accepted`                                                                                                                                                            |
| `running`                 | `awaiting_review` | runner 回 `run.finished{ok}`，且 Diff 与检查结果已入库                                                                                                                              |
| `running`                 | `failed`          | `run.finished{error}`、超时、runner 失联超过宽限期（`error_code`：`executor_failed` / `timeout` / `runner_lost` / `binding_invalid`）                                               |
| `queued`                  | `cancelled`       | 用户取消（无需 runner 参与）                                                                                                                                                        |
| `dispatching` / `running` | `cancelling`      | 用户取消                                                                                                                                                                            |
| `cancelling`              | `cancelled`       | runner 回 `run.cancelled`，或 runner 失联超过宽限期                                                                                                                                 |
| `awaiting_review`         | `merging`         | 用户批准，且提交的 `head_sha` 与库中一致；Diff 被截断时还须带 `confirmTruncated: true`                                                                                              |
| `merging`                 | `merged`          | runner 回 `merge.succeeded`                                                                                                                                                         |
| `merging`                 | `awaiting_review` | runner 回 `merge.conflict` 或前置条件不满足（`error_code`：`merge_conflict` / `checkout_dirty` / `not_on_default_branch`），或 runner 失联超过宽限期（`runner_lost`）；可处理后重试 |
| `awaiting_review`         | `rejected`        | 用户打回并填写反馈；**同一事务内**创建 `parent_run_id = 本 run`、`feedback = 反馈` 的新 `queued` run，从父 `head_sha` 继续                                                          |

规则：

- 转移表定义在 `packages/protocol`，UI 据此决定哪些操作可用。
- 所有转移只经过 `apps/api` 的一个 `transitionRun()` 函数，用条件更新（`WHERE status = :from`）防并发。
- 用户意图（取消、合并）由中间态 `cancelling` / `merging` 表达并落库，runner 在线时立即下发，离线时在重连后补发。
- `failed` / `cancelled` 的 run 可“重试”：在同一 task 下新建 run。
- run 进入终态（`merged / rejected / failed / cancelled`）后，runner 自动清理对应 worktree，分支保留（子 run 需要从父 `head_sha` 继续）。

### 3.3 三条核心通信链路

#### 1. 业务读写（Client ↔ `apps/api`）

- 统一走 oRPC `/rpc`；事件查询强制游标增量拉取：`listEvents({ runId, afterSeq })`。
- 全端强制登录：
  - **Web**：GitHub OAuth → Cookie session。
  - **Desktop**：生成 `code_verifier` / `code_challenge` 与 `state` → 系统浏览器打开 web 登录页（带 challenge 与 state）→ 登录后 api 生成与 challenge 绑定的一次性 code（≤60 s、单次有效，存 `verifications`）→ 跳转 `kipivo://auth/callback?code=…&state=…` → Desktop 校验 `state`，用 `code + code_verifier` 换取 bearer session → 存系统钥匙串。
  - **Mobile**：使用 `@better-auth/expo` 完成浏览器登录 + deep link 回跳，凭证存 `expo-secure-store`。
  - **CLI / kipivod**：`kipivo login` 走 Device Flow，用户在浏览器确认后，api 注册该机器为 runner 并签发 `runner_token`。不做 PAT。

#### 2. 实时同步（`apps/api` → Clients）

- 写库提交后，通过 **Redis Pub/Sub** 广播极轻的**无内容失效信号**（topic：`workspace:<id>` / `run:<id>`）。
- 对高频 `run:<id>` 事件做 **250ms 节流合并广播**（终态状态变更立即广播），避免高频事件导致客户端请求风暴。
- SSE 端点与 `/rpc` 使用同一套鉴权（cookie 或 bearer），订阅时校验每个 topic 的访问权限。
- `packages/client` 用**注入的 `fetch`** 读取并解析 SSE 流（浏览器、Tauri webview、`expo/fetch` 都支持），不用 `EventSource`，因为它不能携带 `Authorization` 头，而且是 DOM API；鉴权方式由宿主注入。
- 收到 run topic 信号 → `listEvents({ runId, afterSeq })` 增量追加；其他 topic → 失效对应查询；断线重连或窗口 / App 回到前台 → 刷新所有活跃查询。

#### 3. 本机执行反连（`kipivod` → `apps/api`）

本机 `kipivod` 携带 `runner_token` 主动发起 WS 长连接至 `/ws/runner`，第一条消息必须是 `hello`。

| 方向 | 消息                                 | 要点                                                                                                                                                                              |
| :--- | :----------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R→S  | `hello`                              | `protocol_version: 1`, `runner_version`, `capabilities{executors[], max_concurrency}`, `active_runs[{run_id, last_acked_seq}]`（能服务哪些项目以 `runner_project_bindings` 为准） |
| S→R  | `welcome`                            | 接受或拒绝（版本不兼容 → `protocol_incompatible`）；告知每个 active run 从哪个 seq 续传；列出本机哪些 run 已到终态、可清理 worktree                                               |
| S→R  | `run.start`                          | `run_id, project_id, prompt, feedback?, executor, model?, base_ref, parent_head_sha?`（见 §3.4 约束）                                                                             |
| S→R  | `run.cancel`                         | `run_id`                                                                                                                                                                          |
| S→R  | `run.merge`                          | `run_id, head_sha`                                                                                                                                                                |
| R→S  | `run.accepted`                       | `run_id, branch, base_sha`                                                                                                                                                        |
| R→S  | `events`                             | `run_id, events[{seq, kind, payload}]`，每 100ms 或 20 条一批                                                                                                                     |
| S→R  | `ack`                                | `run_id, seq`（已连续持久化的最大 seq）                                                                                                                                           |
| R→S  | `artifact`                           | `run_id, kind, content, truncated`                                                                                                                                                |
| R→S  | `run.finished`                       | `run_id, outcome(ok / error), head_sha, summary, error_code?`                                                                                                                     |
| R→S  | `run.cancelled`                      | `run_id`                                                                                                                                                                          |
| R→S  | `merge.succeeded` / `merge.conflict` | `run_id, merged_sha` / `error_code`                                                                                                                                               |
| 双向 | `ping / pong`                        | 心跳；服务端刷新 Redis `runner:online:<id>` TTL                                                                                                                                   |

可靠性规则：

1. **派发与意图补发由 DB 状态驱动**：runner 上线、新 run 创建、run 被打回、或任意 run 进入终态释放并发槽位时，服务端在满足 `dispatching + running < max_concurrency` 的前提下，下发该 runner 能执行的 `queued` / `dispatching` run，以及处于 `cancelling` / `merging` 的 run 对应指令。消息丢了，下一次触发会重发；runner 端对同一 `run_id` 的指令幂等。
2. **事件至少投递一次 + 幂等写入**：runner 先把事件写本地 spool（`~/.kipivo/runs/<run_id>/events.jsonl`）再发送，收到 `ack(seq)` 后丢弃已确认部分；重连后从 `last_acked_seq + 1` 重放。
3. **失联宽限期**：runner 断线后，`dispatching` 立即退回 `queued`；`running` / `cancelling` / `merging` 保持原状态，超过宽限期（通过环境变量 `RUNNER_LOST_GRACE_MS` 配置，默认 10 分钟，便于测试调小）仍未重连才由定时扫描分别转为 `failed(runner_lost)` / `cancelled` / `awaiting_review(runner_lost)`。
4. **合并锚点**：`run.merge` 携带 `head_sha`，runner 确认分支头一致后才执行。
5. **在线状态**：以 Redis `runner:online:<id>` TTL 为准；`runners.last_seen_at` 只在连接 / 断开时写入，用于展示“最后在线时间”。
6. **单实例与凭证共享**：`kipivod` 通过 `~/.kipivo/daemon.lock` 保证单机单实例；CLI 与 Desktop 共用 `~/.kipivo/credentials`（权限 0600）；Desktop 启动时优先探测复用已有守护进程。
7. **协议契约**：每种消息在 `packages/protocol/fixtures/ws-messages.json` 中至少有一个样例，`bun test`（Zod）与 `cargo test`（serde 双向）都必须通过；修改协议必须同步更新 fixtures。

### 3.4 本机安全边界与合并规则

**安全边界（写入 AGENTS.md 红线）**

- `run.start` 只能携带 §3.3 表中列出的字段，**不得携带命令、环境变量或路径**；不得为服务端 → runner 的任何消息新增可执行字段。
- 检查命令来自仓库根目录的 `.kipivo.toml`，**从 `base_sha` 读取**，防止 executor 在 worktree 里改掉检查配置：

  ```toml
  [checks]
  typecheck = "bun run typecheck"
  test = "bun test"
  ```

- `local_path` 只由 runner 自己从本机配置解析；执行前校验该目录存在且 git remote 与 `projects.repo_url` 一致，否则拒绝执行，run 转为 `failed(binding_invalid)`。
- Worktree 放在 `~/.kipivo/worktrees/<project_id>/<run_id>`，不放进用户仓库目录。
- 单个 run 和单个检查都有超时，超时杀整个进程组；输出截断。
- 传给 executor 进程的环境变量走白名单，`runner_token` 绝不传入。

**合并规则**

- 0→1 只支持一种策略：`squash`（`git merge --squash` 后提交，提交信息取 task 标题与 run 摘要）。
- Diff 基准：包括打回生成的子 run 在内，上报的 Diff Artifact 始终以 `git merge-base default_branch head_sha` 为基准，保证审核所见与实际 squash 合入的代码 100% 一致。
- 合并目标：`local_path` 处的主 checkout 的 `default_branch`。
- 前置条件：主 checkout 工作区干净，且当前就在 `default_branch` 上；不满足则返回 `checkout_dirty` / `not_on_default_branch`，不做任何改动。
- 产生冲突时中止合并并恢复原状，返回 `merge_conflict`。

---

## 4. 分阶段执行里程碑（M0 – M5）

每个里程碑均作为独立、有清晰边界和验收命令的阶段推进，验收通过后再进入下一阶段。各阶段详细可执行任务书已拆分至 `plans/`：

- [M0：仓库基座、工具链、CI 与规范文档](plans/m0-foundation.md)
- [M1：共享契约与 `apps/api` 控制面核心](plans/m1-api-protocol.md)
- [M2：Rust 本机引擎 `kipivod` 与 CLI](plans/m2-rust-runner.md)
- [M3：前端共享 SDK、i18n、UI、控制台区块](plans/m3-frontend-shared.md)
- [M4：`apps/web`、黄金 E2E 与 `apps/desktop`](plans/m4-web-desktop-e2e.md)
- [M5：`apps/mobile`（Expo）与推送](plans/m5-mobile-push.md)

### M0：仓库基座与规范文档

- **目标**：初始化全新 Monorepo 骨架、根目录配置、CI 与工程约束文档。
- **交付物**：
  - `package.json`（Bun workspaces + catalog + scripts：`lint` / `format` / `format:check` / `typecheck` / `test` / `check`）、`tsconfig.base.json`、`turbo.json`、`oxlint.json` / `.oxfmtrc.json`、`lefthook.yml`（oxlint + oxfmt + `cargo fmt --check`）、`.gitignore`
  - `bun run check` = `oxfmt --check` + `oxlint` + `turbo run typecheck test` + `cargo fmt --check` + `cargo clippy --workspace -- -D warnings` + `cargo test --workspace`；此后只能增强、不能削弱
  - `Cargo.toml`（仅 `crates/runner`、`crates/cli`，显式 `exclude = ["apps/desktop/src-tauri"]`）+ 两个能编译的空 crate
  - `docker-compose.yml`（PostgreSQL 17 + Redis 7）
  - `.github/workflows/ci.yml`：bun 与 cargo 带缓存，跑 `bun run check`；预留 PostgreSQL / Redis service（M1 起使用）
  - `AGENTS.md`（5 个前端包红线、Rust/TS 编码约束、`protocol`/`client` 零 Node/DOM 红线、修改 WS 协议必须同步更新 `fixtures/ws-messages.json`、状态转移只走 `transitionRun()`、§3.4 本机安全边界、厂商名只出现在 executor 适配器）与 `ARCHITECTURE.md`（含 §3.2 转移表与 §3.3 通信链路）
- **验收标准**：`bun install && bun run check` 通过；CI 绿。

### M1：共享契约与 `apps/api` 控制面核心

- **目标**：聚焦后端控制面，打通数据库、基础鉴权（含 Device Flow）、oRPC 契约、节流 SSE 失效广播与 Runner WS 双向网关（`i18n` 与 `ui` 推迟至 M3，Desktop deep link 登录推迟至 M4）。
- **交付物**：
  - `packages/protocol`：oRPC 契约、Zod Schema、错误码枚举、runs 转移表、Runner WS 协议类型（`hello` / `welcome` / `run.start` / `run.cancel` / `run.merge` / `ack` / `events` / `artifact` / `run.finished` / `run.cancelled` / `merge.*`）、跨语言契约样例 `fixtures/ws-messages.json`
  - `apps/api`：
    - Hono 入口；Drizzle 认证层 + 8 张业务表 Schema 与迁移（应用层 UUIDv7）
    - Better Auth：GitHub OAuth + 仅非生产环境 Dev Login + **Device Flow** + `runner_tokens` 鉴权
    - 核心 oRPC Procedures：workspace / runner（`register` / `revoke`）/ project / binding（用户只读；`binding.link` 仅接受 runner token）/ task / run（`create` / `cancel` / `approve(headSha, confirmTruncated?)` / `reject(feedback)` / `retry`）/ `listEvents(afterSeq)`
    - `transitionRun()` 统一状态转移
    - Redis Pub/Sub + 节流 SSE 无内容失效流（topic 鉴权）
    - `/ws/runner` 反连网关：`hello` / `welcome`、DB 状态驱动的派发与意图补发、幂等事件入库 + `ack`、2MB Artifact 截断、失联宽限期判定、Redis 在线 TTL
- **验收标准**：
  - `docker compose up -d` 后迁移成功
  - `packages/protocol` fixture 校验通过
  - `apps/api` 单测（`bun test`）全部通过，至少覆盖：状态转移表穷举、跨空间越权访问被拒、用过期 `head_sha` 批准被拒、截断 Diff 未确认时批准被拒、打回后生成子 run；以及用 fixtures 驱动的假 runner 覆盖：重复事件幂等、断线后从 `last_acked_seq` 续传、离线时创建的 run 在上线后被派发、离线期间的取消 / 合并意图在重连后补发
  - `turbo run typecheck` 通过

### M2：Rust 本机引擎 `kipivod` 与 CLI

- **目标**：实现可独立编译运行的 Rust 本机执行器与 CLI，跑通“WS 反连 → Worktree 隔离执行 → 批量上报事件与 Diff → 打回迭代 → 合并”。
- **交付物**：
  - `crates/runner`：
    - Git Worktree 创建 / 终态自动清理（保留分支）/ `squash` 合并（含前置条件检查与冲突上报）
    - `AgentExecutor` 抽象：1 个外部 Coding Agent CLI 适配器 + 1 个确定性 `MockExecutor`
    - 从 `base_sha` 读取 `.kipivo.toml` 执行检查（超时、截断）；Unified Diff 与检查结果生成
    - WS 自动重连与心跳、`hello` 上报 active runs、事件批处理上报、本地 spool + `ack` 续传
    - 单实例锁（`daemon.lock`）；`local_path` 与 `repo_url` 一致性校验
    - 读取 `packages/protocol/fixtures/ws-messages.json` 的 `serde_json` 双向契约测试
  - `crates/cli`：
    - `kipivo login`：Device Flow → 注册 runner → 凭证写入 `~/.kipivo/credentials`（0600）
    - `kipivo link`：在仓库目录内执行，调用 `binding.link` 按 git remote 匹配或创建 project，并把路径写入本机配置
    - `kipivo daemon`（`kipivod` 常驻）、`kipivo status`
  - `scripts/smoke-runner.ts`：固化无 UI 端到端冒烟脚本（临时仓库 → `kipivo link` → 创建任务 → `MockExecutor` 执行 → 上报 Diff 与检查结果 → 打回并填写反馈 → 子 run 执行 → 批准 → 验证改动已 squash 合入 `default_branch`），接入 CI
- **验收标准**：`cargo test --workspace`（含跨语言 JSON fixture 测试与临时 git 仓库集成测试）、`cargo clippy --workspace -- -D warnings` 全部通过；`bun run scripts/smoke-runner.ts` 一次跑通。

### M3：前端共享 SDK、i18n、UI（含 Tokens）与控制台区块

- **目标**：构建前端数据层、多语言体系、原子组件库、核心 Proof-of-Work 业务区块。
- **交付物**：
  - `packages/client`：oRPC Client（注入 `fetch` 与鉴权方式）、基于注入 `fetch` 的 SSE 失效监听器（含断线重连、窗口回前台自动刷新）、TanStack Query Hooks（含 `events` 游标增量追加）
  - `packages/i18n`：Lingui 配置、英文/中文目录骨架、后端错误码到多语言文案的统一映射
  - `packages/ui`：Tailwind v4（内聚 `@theme` 明暗语义化 Design Tokens）+ Base UI + shadcn 原子组件（统一 `size` 高度规范，纯 Web）
  - `packages/blocks`：`HostProvider` 接口 + 3 个核心业务区块：
    - `CommandBar`：快速派活
    - `AgentTimeline`：结构化步骤时间线
    - `DiffReviewPane`：代码 Diff + 自动检查徽章 + 批准 / 带反馈打回；Diff 被截断时显示提示并要求二次确认；展示合并失败原因（冲突、工作区不干净、不在默认分支）
- **验收标准**：`turbo run typecheck build` 通过且 `packages/ui`、`packages/blocks` 零平台硬编码。原组件实验室及其验收项保留在 M3 分步计划中作为历史记录。

### M4：`apps/web`、黄金 E2E 与 `apps/desktop`（Tauri 2 薄壳）

- **目标**：落地浏览器控制台并用 E2E 护住主链路，再落地轻量原生感桌面端；建议顺序：web → E2E → desktop。
- **交付物**：
  - `apps/web`：极简落地/登录页 + 浏览器 `HostProvider` + 完整控制台路由 + Runner 管理页（在线状态、吊销）
  - `tests/e2e`：Playwright 3 条基于 Dev Login + 真实 `kipivod` + `MockExecutor` 的主链路测试，接入 CI：
    1. 登录 → 进入控制台 → 看到在线 runner
    2. 派活 → 时间线实时出现事件 → 到达待审核
    3. 查看 Diff 与检查结果 → 打回 → 第二轮 → 批准 → 合并完成
  - `apps/api` 增量：Desktop deep link 登录端点（§3.3）；CORS 放行 Tauri origin
  - `apps/desktop`：Tauri 2 薄壳（独立 `src-tauri/Cargo.toml`，Overlay Titlebar、系统托盘状态、全局快捷键、deep link 登录、优先探测复用或托管拉起本机 `kipivod`；无凭证时调用 `runners.register` 签发 runner token 写入 `~/.kipivo/credentials`）+ 纯静态 Vite SPA + 桌面 `HostProvider`
- **验收标准**：`apps/web` 构建产物零 Story CSS 污染；`tests/e2e` 3 条用例在 CI 稳定通过；`apps/desktop` 前端构建与 `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过；本地全链路（Desktop 登录 → 派活 → `kipivod` 执行 → 实时时间线 → Diff 审核 → 合并）手动跑通。

### M5：`apps/mobile`（Expo）与推送

- **目标**：落地移动端原生审批 / 派活体验，并补齐推送通知。
- **交付物**：
  - `apps/mobile`：锁定稳定 Expo SDK + Expo Router + `@better-auth/expo`（凭证存 `expo-secure-store`）+ 极简本地 `theme.ts`（走系统语义色）+ 渐进 `@expo/ui`（带 RN fallback）+ 复用 `protocol / client（注入 expo/fetch）/ i18n`，实现项目 / 任务列表、实时进度、Diff 摘要与一键批准 / 带反馈打回
  - `apps/api` 增量：`push_tokens` 表；run 进入 `awaiting_review` / `failed` 时直接调用 Expo Push 发送，失败只记日志，不引入队列
- **验收标准**：`apps/mobile` TypeScript 类型检查与 `npx expo-doctor` 通过；真机（dev build）手动验收：收到推送 → 打开 → 批准；全仓库 `bun run check` 全绿。

---

## 5. 阶段二演进路线（M6 – M14：向常驻 AI 队友 / Grok Bot 形态演进）

在 M0–M5 全栈闭环（含 TanStack Start 路由统一与 shadcn Base Nova 底座）的基础上，保持 **“Bun + Hono 控制面大脑 + Rust 本机之手 + 朴素 TS 状态机”** 架构不变，共享包由“固定 5 个”放宽为“三层依赖准入原则”，分阶段演进为跨终端的常驻 AI 队友与代码控制面：

- [M6：ACP 多 Agent 协议、流式时间线、Diff 审核升级与控制面清债](plans/m6-acp-streaming-diff.md)
- [M7：Bot 持续对话、Pi `BotRuntime` 与非阻塞审批策略](plans/m7-bots-approvals.md)
- [M8：Routines 定时任务、Space 隔离 Memory 与暂缓扩展的 IM 渠道](plans/m8-routines-memory-im.md)
- [M9：云端持久 Sandbox Computer 与浏览器人工接管](plans/m9-sandbox-computer.md)
- [M10：`packages/i18n` 迁移至 `@inlang/paraglide-js`](plans/m10-i18n-paraglide.md)
- [M11：文件附件、大产物对象存储与 Runner 安全拉取](plans/m11-files-storage.md)
- [M12：MCP、外部连接器与 Skills 生态](plans/m12-mcp-connectors-skills.md)
- [M13：BYOK 模型密钥管理、设置中心与费用/循环熔断](plans/m13-byok-settings-limits.md)
- [M14：设计系统 (`DESIGN.md`)、UI 视觉精修与生产分发](plans/m14-design-system-release.md)
- [M15：体验打磨与高杠杆扩展（Markdown、双栏 Diff、外部 Skill 导入、Mobile 流畅度与 CLI 分发）](plans/m15-polish-extensions.md)
- [M16：公网防护加固、账号自助管理、公开合规页与 Web SSR SEO](plans/m16-account-security-compliance.md)
- [M16A：Console 命名规范与 `/console` 路由](plans/m16a-console-rename.md)
- [M16B：三端控制台布局与信息架构重构（Web/Desktop 左侧栏 + Mobile 原生 4-Tab、设备切换与分组卡片）](plans/m16b-layout-redesign.md)
- [M16C：本机守护进程日志与诊断](plans/m16c-runner-diagnostics.md)
- [M17：GitHub PR 交付、隐藏 Git Ref Checkpoint 回滚与非阻塞 Subagents](plans/m17-pr-checkpoints-subagents.md)
- [M18：事件驱动 Webhooks 与反向 MCP Server（OAuth 2.1）](plans/m18-webhooks-mcp-server.md)
- [M19：Mobile 语音派活、独立文件库 (`/files`) 与多 IM 渠道矩阵](plans/m19-voice-files-im-matrix.md)
- [M20：多人团队 Workspace / RBAC、分级/智能审批、外部密钥与 Prometheus 指标](plans/m20-team-rbac-enterprise-auth.md)
- [M21：弹性云端 Sandbox、订阅套餐与精细化 Token / 资源计费引擎](plans/m21-cloud-sandbox-billing.md)
- [M22：内部运维台、账号治理与全维度用量监控大盘](plans/m22-ops-console-usage-monitoring.md)
- [M23：日常生产力收口（全文搜索、通知中心、Routines 进阶、快捷指令、原始日志耗时与备份导出）](plans/m23-search-inbox-templates-export.md)
- [M24：Proof-of-Work 深化、多 Bot 群聊协作与可分享交付（行级批注、AI 解冲突、视觉预览、Pages 与 Guest Links）](plans/m24-pow-bot-loop.md)
- [M25：端侧原生亮点、异构多仓调度与外部生态（悬浮派活、Share Sheet、进度通知、Runner 标签、多仓与 Issue 双向同步）](plans/m25-native-ecosystem.md)

**当前优先级**：按 M16A → M16B → M16C 完成 Wave 1，随后进入真机验收和公开 Beta。

- [R1 – R4：线上实测、Mobile 真机验收、压测加固与公开 Beta 发布计划](plans/release-beta.md)
- 自托管与桌面签名发布参考：[infra/selfhost/README.md](infra/selfhost/README.md)、[infra/railway/README.md](infra/railway/README.md)
- Mobile 真机开发与验收参考：[apps/mobile/README.md](apps/mobile/README.md)
