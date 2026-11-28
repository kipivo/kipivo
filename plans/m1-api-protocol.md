# M1：共享契约 (`packages/protocol`) 与控制面核心 (`apps/api`)

> 前置条件：M0 已完成且 `bun run check` 全绿。上游权威规范：[PLAN.md](../PLAN.md)、[AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：本阶段只做 `packages/protocol` 与 `apps/api`；**不做** `packages/i18n`、`packages/ui`、`packages/blocks`、Desktop deep link 登录端点（M4）以及 Rust runner 实现（M2）。

## 1. 目标

聚焦后端控制面，打通 PostgreSQL 17 数据库、基础鉴权（含 Device Flow）、oRPC 契约、统一 `runs` 状态机、Redis Pub/Sub 节流 SSE 无内容失效流，以及 `/ws/runner` 双向反连网关。

## 2. 交付清单

### 2.1 `packages/protocol`

- 零 Node/Bun/DOM 专属 API 依赖，纯 TS + Zod + oRPC contract。
- 核心内容：
  - oRPC 契约与 Zod Schema：workspace、runner（`register` / `revoke`）、project、binding（`binding.link` 仅 runner token）、task、run（`create` / `cancel` / `approve(headSha, confirmTruncated?)` / `reject(feedback)` / `retry`）、`listEvents(afterSeq)`
  - 错误码枚举（供后端返回、前端 `i18n` 映射；包含 `executor_failed` / `timeout` / `runner_lost` / `binding_invalid` / `merge_conflict` / `checkout_dirty` / `not_on_default_branch` / `protocol_incompatible` 等）
  - 完整 `runs` 状态枚举与合法转移表（`PLAN.md` §3.2），供后端校验与前端按钮可用性判断
  - Runner WS 协议类型（`protocol_version: 1`）：`hello` / `welcome` / `run.start` / `run.cancel` / `run.merge` / `run.accepted` / `events` / `ack` / `artifact` / `run.finished` / `run.cancelled` / `merge.succeeded` / `merge.conflict` / `ping` / `pong`
  - 安全约束校验：`run.start` Schema 严禁包含命令、环境变量或路径字段
  - 跨语言契约样例：`packages/protocol/fixtures/ws-messages.json`（覆盖全部 WS 消息类型）+ `bun test` Zod 校验单测

### 2.2 `apps/api`

- DB/Auth/Redis 代码全部内聚在 `apps/api/src/`，不拆微包。
- **PostgreSQL + Drizzle ORM**：
  - 应用层生成 UUIDv7（`Bun.randomUUIDv7()`），Better Auth ID 生成配置同步使用 UUIDv7。
  - 认证层表（Better Auth 及 Device Flow 插件生成）+ `runner_tokens`（`runner_id, token_hash, token_prefix, revoked_at`，只存哈希）。
  - 8 张核心业务表：`workspaces`、`runners`、`projects`、`runner_project_bindings`（`(runner_id, project_id)` 唯一键，`local_path` 仅作 UI 展示）、`tasks`、`runs`（含 `parent_run_id`、`base_sha`、`head_sha`、`feedback`、`error_code`）、`events`（`(run_id, seq)` 联合主键）、`artifacts`（单条文本 2MB 硬上限截断 + `truncated` 标记）。
  - 生成并验证 Drizzle 迁移脚本。
- **Better Auth 鉴权**：
  - GitHub OAuth（Web Cookie session）。
  - 仅非生产环境开启极简 Dev Login（方便本地联调、冒烟与 M4 E2E）。
  - Device Flow（供 M2 `kipivo login` 使用，确认后注册 runner 并签发 `runner_token`；不做 PAT）。
  - `runner_tokens` 鉴权中间件（用于 `/ws/runner` 与 `binding.link`）。
  - 用户首次登录自动创建个人 `workspace`。
- **核心 oRPC Procedures（`/rpc`）**：
  - 所有查询与变更强制校验 workspace 归属，防止跨空间越权。
  - `runners.register` / `runners.revoke`；在线状态从 Redis `runner:online:<id>` TTL 派生，`last_seen_at` 仅在连接/断开时写 DB。
  - `binding.link` 仅接受 `runner_token`，可在 runner 所属 workspace 按 `repoUrl` 匹配或创建项目，也可按 `projectId` 绑定。返回绑定和项目元数据。用户侧对 `runner_project_bindings` 只读。
  - `runs` 操作统一经过唯一的 `transitionRun()` 条件更新函数（`WHERE status = :from`）：
    - `approve` 校验入参 `headSha` 与已保存的 SHA 一致。若关联 Diff Artifact `truncated === true` 则必须显式传 `confirmTruncated: true`。
    - `reject(feedback)` 在同一事务内将当前 run 置为 `rejected` 并创建 `parent_run_id = 本 run`、`feedback = 反馈` 的新 `queued` run。
  - `listEvents({ runId, afterSeq })` 游标增量查询。
- **实时失效 SSE**：
  - 写库提交后通过 Redis Pub/Sub 发布无内容失效信号（`workspace:<id>` / `run:<id>`）。
  - 同一 `run:<id>` 高频事件做 250ms 节流合并广播，终态变更立即广播。
  - SSE 端点与 `/rpc` 共用鉴权（cookie 或 bearer），订阅时校验每个 topic 权限。
- **`/ws/runner` 反连网关**：
  - 校验 `runner_token`，首包必须为 `hello`，回 `welcome`（版本不兼容返 `protocol_incompatible`；告知每个 active run 续传 seq 及已终态可清理 worktree 的 run 列表）。
  - DB 状态驱动的派发与意图补发：runner 上线、新 run 创建、run 被打回、或任意 run 进入终态释放槽位时，在满足 `dispatching + running < max_concurrency` 的前提下派发 `queued` / `dispatching` run，并补发 `cancelling` / `merging` 指令。
  - 批量接收 `events` 使用 `ON CONFLICT (run_id, seq) DO NOTHING` 幂等入库，回复 `ack(seq)`（已连续持久化的最大 seq）。
  - 接收 `artifact` 执行 2MB 截断与 `truncated` 标记。
  - `ping / pong` 刷新 Redis `runner:online:<id>` TTL；断线时 `dispatching` 立即退回 `queued`；`running` / `cancelling` / `merging` 由定时扫描在超过 `RUNNER_LOST_GRACE_MS`（默认 10 分钟，可环境变量配置）后分别转 `failed(runner_lost)` / `cancelled` / `awaiting_review(runner_lost)`。
- **CI 更新**：在 `.github/workflows/ci.yml` 启用 PostgreSQL 17 与 Redis 7 services 运行 `apps/api` 测试。

## 3. 验收标准

1. `docker compose up -d` 后数据库迁移成功执行。
2. `packages/protocol` 的 `fixtures/ws-messages.json` Zod 校验测试通过。
3. `apps/api` 单测（`bun test`）全部通过，且必须覆盖：
   - `runs` 状态转移表合法与非法转移穷举
   - 跨空间越权访问被拒
   - 过期 `head_sha` 批准被拒
   - 截断 Diff 未带 `confirmTruncated: true` 时批准被拒
   - 打回后同事务生成子 run（带 `parent_run_id` 与 `feedback`）
   - 使用 fixtures 驱动的假 runner 覆盖：重复事件幂等、断线后从 `last_acked_seq` 续传、离线创建的 run 上线后派发、离线期间取消/合并意图重连后补发、超过 `RUNNER_LOST_GRACE_MS` 转 `runner_lost`
4. `bun run check` 全绿（含 `turbo run typecheck`）。
