# M17C：原始终端输出直看、步骤耗时分析、视觉预览对比与预审闭环

> **执行顺序**：Wave 2 · 第 3 个（紧接 M17B 之后）。
> **前置条件**：M17B 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与边界红线**：
>
> - `.kipivo.toml` 的 `[preview]` 配置必须严格从 **`base_sha`** 读取（防止 Executor 在 worktree 中篡改命令），命令执行受超时、进程组强杀、环境变量白名单与单文件大小上限保护。
> - 视觉预览与原始大日志继续走 M11 控制面文件存储与鉴权流式下载（带 `nosniff` / `CSP: sandbox`），严禁将用户代码/图片暴露为公开 URL。
> - 打回反馈沉淀的 Memory/Skill 建议必须经用户**显式一键确认**才写入，绝不静默污染 Memory。
> - 预审 Reviewer Bot 强制限制为只读分析（不分配写入/合并工具），且自动化测试禁止调用真实模型，一律使用 mock。

## 1. 目标

补齐 Proof-of-Work 审核证据链的最后四块拼图：查看原始终端输出与分阶段耗时、前端 UI 改动前后视觉对比、只读 Reviewer Bot 自动风险预审，以及从打回反馈中一键沉淀团队规范到 Memory/Skill。

## 2. 交付清单（施工级明细）

### 2.1 原始终端输出直看与分阶段耗时分析（`crates/runner` + `packages/protocol` + `apps/api` + `packages/blocks`）

- **分阶段耗时持久化（`apps/api/src/db/schema/runs.ts` + `packages/protocol/src/run.ts`）**：
  - `runs` 新增可选 `timings: jsonb`（`{ queuedMs?, worktreeMs?, executorMs?, checks?: Array<{ name, durationMs, ok }>, mergeMs? }`），由控制面计算排队耗时，由 Runner 在 `run.finished` / `merge.succeeded` 附带各阶段耗时（向后兼容可选字段，同步更新 `fixtures/ws-messages.json`）。
- **原始日志视图（`packages/blocks/src/timeline/`）**：
  - `AgentTimeline` 增加「结构化步骤 / 原始终端输出」切换：
    - 清洗不安全控制符并安全渲染基础 ANSI 颜色（严禁 `dangerouslySetInnerHTML`）；
    - 支持页内关键字搜索与高亮、一键下载完整原始日志文本（超过内联上限的日志复用 M11 文件流式下载）；
    - 顶部展示分阶段耗时条，便于定位慢测试或慢命令。

### 2.2 前端视觉预览与前后对比 Artifact（`crates/runner` + `apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`）

- **解决 `artifacts` / `files` 唯一约束冲突的明确设计**：
  - 现有 `artifacts` 主键为 `(run_id, kind)`，`files` 表存在 `unique(run_id, artifact_kind)`。为支持同一 Run 上传多张 Before/After 截图，明确采用以下无破坏方案（`db:generate` 生成迁移）：
    1. `packages/protocol/src/files.ts` 的 `fileKind` 新增 `'preview_asset'`；`apps/api/src/db/schema/files.ts` 调整 `files_artifact_scope` CHECK 约束，允许 `kind = 'preview_asset'` 绑定 `run_id` 且 `artifact_kind IS NULL`（从而不受 `(run_id, artifact_kind)` 唯一约束限制，同时继续受 Run 归属与过期回收保护）；
    2. `packages/protocol/src/run.ts` 的 `artifactKind` 新增 `'visual_preview'` 与 `'ai_review'`；
    3. Runner 上传多张预览图片（PNG/WebP/JPEG，每张与总数均有硬上限如单张 ≤5MB、单 Run ≤10 张）拿到 `fileId` 后，上报单条 `artifact(kind = 'visual_preview')`，其 `content` 为结构化 JSON Manifest：`{ items: Array<{ label, beforeFileId?, afterFileId? }> }`。
- **Runner 配置读取（`crates/runner`）**：
  - 从 `base_sha` 读取 `.kipivo.toml` 的可选 `[preview]` 块（`before_cmd?`、`after_cmd?`、`glob` 如 `.kipivo-preview/*.png`、`timeout_secs?`），在隔离 worktree 内安全执行并按白名单 MIME 上传。
- **前端对比 UI**：
  - Web / Desktop `DiffReviewPane` 与 Mobile Run 详情在存在 `visual_preview` Artifact 时，渲染「Before / After」并排或滑块对比视图，便于在手机上直接看 UI 改动效果再拍板。

### 2.3 打回反馈一键沉淀 Memory / Skill（`apps/api` + `packages/protocol` + `packages/blocks`）

- **Schema（`apps/api/src/db/schema/memory.ts` + `db:generate`）**：
  - 新增 `memory_suggestions` 表：`id, workspace_id, project_id?, bot_id?, source_run_id, suggested_content, target_kind ('memory' | 'skill'), status ('pending' | 'accepted' | 'dismissed'), created_at`。
- **提炼与确认流程**：
  - 当用户提交 `runs.reject`（含整体反馈或行级批注）时，生成 1–2 条可复用的规范建议（优先由轻量模型提炼，未配置模型时用确定性规则抽取非空反馈草稿）落为 `pending`；
  - 新增 oRPC：`memories.listSuggestions({ workspaceId })`、`memories.resolveSuggestion({ suggestionId, decision: 'accept' | 'dismiss', editedContent? })`；
  - 仅在用户点击确认后才真正写入 `memories`（`scope: 'workspace'`）或 `skills`。

### 2.4 只读 Reviewer Bot 预审摘要（`apps/api` + `packages/protocol` + `packages/blocks` + `apps/mobile`）

- **Schema**：`projects` 新增可选 `reviewer_bot_id`（外键指向 `bots.id`，校验归属同一 Workspace）。
- **执行机制**：
  - 当执行型 Run 进入 `awaiting_review` 时，若对应 Project 配置了 `reviewer_bot_id` 且模型可用，控制面异步触发一次**纯只读预审**（不给工具、仅喂入截断保护后的 Diff 与 `.kipivo.toml` 检查结果），产出结构化风险摘要（安全边界、缺失测试、破坏性变更、风险等级）存为 `artifacts(run_id, kind = 'ai_review')` 并通过 SSE 失效通知前端；
  - 预审失败或超时不影响主 Run 审核（降级不阻塞审批）；Web/Desktop/Mobile 在审批卡片与 Diff 顶部优先展示风险摘要。

## 3. 验收标准

1. `packages/protocol/fixtures/ws-messages.json` 覆盖新增 `timings` 与新 `artifactKind`，TS（Zod）+ Rust（serde）双向测试全绿。
2. `crates/runner` 集成测试覆盖：从 `base_sha` 读取 `[preview]` 配置（篡改 worktree 中的 `.kipivo.toml` 无效）、超时强杀与多图 `visual_preview` manifest 上报。
3. `apps/api` 单测覆盖：
   - `preview_asset` 多文件绑定同一 Run 不撞唯一键、跨空间下载拦截与过期清理；
   - `memory_suggestions` 生成与仅在用户显式 `accept` 后入库 Memory/Skill；
   - Reviewer Bot 预审写入 `ai_review` Artifact（mock 模型），且预审失败不阻塞主 Run 审批。
4. `packages/blocks` 单测覆盖 ANSI 清洗（无 HTML 注入）与耗时拆解展示。
5. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
