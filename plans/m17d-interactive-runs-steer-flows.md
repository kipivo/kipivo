# M17D：三档派活执行流、三类运行中交互卡片（含拒绝附言）与实时 `Steer / Queue`

> **执行顺序**：Wave 2 · 第 4 个（紧接 M17C 之后）。
> **前置条件**：M17C 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`packages/protocol/src/ws.ts` 与 `apps/api/src/db/schema/approvals.ts`。
>
> **安全与协议红线**：
>
> - 本里程碑扩展了 Runner WS 协议（结构化交互请求、拒绝附言、运行中 `Steer` / `Queue`）与派活执行流枚举，**动手改代码前必须先更新 [ARCHITECTURE.md](../ARCHITECTURE.md)** 的协议表与审批说明。
> - 修改任意 Runner WS 消息必须同步更新 `packages/protocol/fixtures/ws-messages.json`，并通过 TS（Zod）与 Rust（serde）双向契约测试；通过 `hello.capabilities` 声明新能力（`interactive_prompts?: true`、`run_steer?: true`），保持对旧 Runner 向后兼容。
> - **`S → R` 指令严禁新增可执行命令、环境变量、本机路径或凭证字段**：`run.steer` / `run.queue` / `run.approval_decision` 仅传输受长度上限约束的用户纯文本消息、结构化选项答案或枚举决策。
> - `packages/blocks` 严禁直接引用 Tauri / Expo / React Native API（Desktop「在本地编辑器/终端打开 Worktree」能力必须经 `HostProvider` 可选回调注入，零 `if (isDesktop)` 分支）；`apps/mobile` 严禁引用 `@kipivo/ui` / `@kipivo/blocks`。
> - 修改 Drizzle Schema 必须使用 `bun --filter @kipivo/api db:generate` 生成迁移，自动化测试禁止调用真实模型或真实 Coding Agent。

## 1. 目标

补齐 Kipivo 托管 Run 在「执行过程中」的精细人机交互闭环：支持派活前选择 `Run / Analyze, then do / Wait for Go` 三档流，支持运行中向手机/桌面端推送三类富交互卡片（带 Diff 预览与上下文的权限请求、多选提问、Markdown 方案审批，且拒绝时可附言纠偏），支持运行中实时 `Steer` 插话、`Queue` 排队下一轮与撞额度窗口后自动等待重置续跑，并顺手补齐 Desktop 一键打开本地 Worktree 与 BYOK 常用厂商预设。

### 实施定稿

- 默认 `Run`。按 `hello.capabilities.executor_features` 中具体执行器的 `flow_modes`、`questions`、`steer` 与 `queue` 开放功能。`Wait for Go` 要求执行器能在 Go 前强制只读，通过 Go 后才能切换可写执行，`MockExecutor` 必须覆盖完整流程。未知、旧版或缺少能力的执行器保留其支持的流模式。实时 `Steer` 需要当前轮注入能力，只有顺序输入能力的执行器提供 `Queue`。接收确认通过 `run.input_received` 持久化，重连补发由输入 ID 去重。
- ACP v1 权限响应使用标准格式。控制面持久化拒绝附言，Runner 在拒绝当前请求后将其作为同一会话下一轮纠偏反馈。问题和方案审批按执行器确认的能力提供。
- BYOK 预设覆盖 OpenAI、OpenRouter、Anthropic 原生及兼容端点、DeepSeek、以及自托管 OpenAI-compatible／Ollama 网关。界面提示使用 HTTPS 端点和有效凭证。控制面继续拒绝私网和回环地址，本期不增加 Runner 推理代理。

## 2. 交付清单（施工级明细）

### 2.1 三类运行中交互卡片与「拒绝附言」（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks` + `apps/mobile`）

- **协议与审批模型扩展（`packages/protocol/src/bot.ts` + `ws.ts` + `apps/api/src/db/schema/approvals.ts` + `db:generate`）**：
  - `approvalKind` 新增 `'agent_question'`（结构化多选提问）与 `'plan_review'`（执行前方案审批）；
  - `approvalPayload` 扩展可选结构化上下文字段：
    - `context?: { lastUserPrompt?: string; agentExcerpt?: string }`（展示触发请求前用户的上一句指令与 Agent 刚说的话，帮助手机端一秒看懂原因）；
    - `patchPreview?: string`（针对编辑文件 / `apply_patch` 类权限请求，展示精简 Unified Diff 预览，硬上限截断）；
    - `questions?: Array<{ id: string; prompt: string; options: Array<{ id: string; label: string; description?: string; preview?: string }>; multiSelect?: boolean }>`；
    - `planMarkdown?: string`（`plan_review` 卡片正文，安全 Markdown 渲染）。
  - `approvals.decide` 与 WS `run.approval_decision` 扩展可选：
    - `note?: string`（**Deny with a note / 方案打回附言 / Go 附带说明**，拒绝时告诉 Agent 应该怎么改，而不是直接中断失败）；
    - `answers?: Record<string, string[] | string>`（回复 `agent_question` 的选中项或自定义文本）。
- **Runner 交互桥接（`crates/runner/src/approvals.rs` + `executor/acp.rs`）**：
  - 针对 ACP 权限、提问与计划确认，提取精简编辑 Diff 预览（如 `apply_patch` / edit 工具）与最近上下文摘要上报；
  - 将用户回复的 `note` / `answers` 安全传回对应 ACP 会话。对不接受权限附言的原生响应，按定稿在同一会话发起下一轮。
- **三端交互 UI（`packages/blocks/src/bots/bot-approval-card.tsx` + `apps/mobile/src/bots/approval-card.tsx`）**：
  - **Permission 卡片**：展示项目/设备、触发上下文、编辑 Diff 预览、「允许 / 始终允许 / 拒绝（可展开附言输入框）」；
  - **Question 卡片**：单选/多选选项按钮 + 选项预览块（代码/草图对齐显示）+ 自定义文本补充输入框；
  - **Plan 卡片**：使用安全 Markdown 渲染方案正文，提供「批准并开始执行（Go）」与「附言打回继续规划」。

### 2.2 派活三档执行流：`Run` / `Analyze, then do` / `Wait for Go`（`packages/protocol` + `apps/api` + `packages/blocks` + `apps/mobile`）

- **Schema 与契约（`runs.ts` + `rpc.ts` + `db:generate`）**：
  - 新增 `runFlowMode` 枚举：`'run' | 'analyze_then_do' | 'wait_for_go'`（默认 `'run'`）；
  - `runs` 新增 `flowMode` 列，`runs.create`、`messages.send` 与 WS `run.start` 增加可选 `flow_mode` 字段（严格枚举校验，不传任何可执行指令）。
- **执行行为（`crates/runner` + `apps/api`）**：
  - `run`：保持既有行为直接执行；
  - `analyze_then_do`：先引导执行器分析仓库、有歧义通过 `agent_question` 提问澄清，确认后再在 Worktree 中修改代码与跑 `.kipivo.toml` 检查；
  - `wait_for_go`：先产出分析与 Markdown 方案并通过 `plan_review` 审批卡暂停等待用户点 **Go（可附补充说明）** 后再修改代码，若用户打回附言则继续修订方案。
- **前端选择器**：Web / Desktop / Mobile 的派活与对话框新增轻量三档流切换器（记住最近偏好，默认 `Run`）。

### 2.3 运行中 `Steer`（实时插话）、`Queue`（排队下一轮）与额度重置自动续跑（`packages/protocol` + `apps/api` + `crates/runner` + `packages/blocks` + `apps/mobile`）

- **实时 `Steer` 与 `Queue`**：
  - 新增 oRPC：`runs.steer({ runId, message })` 与 `runs.queueFollowUp({ runId, message })`（校验 Workspace 归属与 Run 处于 `running` 状态，持久化审计消息）；
  - 新增 WS `S → R`：`run.steer { run_id, steer_id, message }` 与 `run.queue { run_id, queue_id, message }`（仅向声明 `run_steer: true` 的 Runner 下发；同步更新 `fixtures/ws-messages.json`）；
  - Runner 在执行器支持会话流式输入时，`steer` 立即注入当前活跃轮次纠偏，`queue` 在当前轮次结束后自动发起下一轮，完成后汇总产出最终 Diff 与检查结果。
- **命中订阅额度上限自动等待重置**：
  - 在 `crates/runner/src/executor/` 识别明确的 rate-limit / usage-limit reset 响应（包含明确重置时间戳且不超过安全上限如 6 小时），上报 `agent.status` 等待事件并挂起等待重置时间后自动续跑一次（用户随时可 `cancel`，受 `run` 总超时与取消信号控制；单测以短时间 mock 验证）。

### 2.4 高爽感端侧小打磨（Desktop 打开本地 Worktree + BYOK 常用厂商预设）

- **Desktop 一键打开本地 Worktree / 分支**：
  - 在 `packages/blocks/src/host.tsx` 的 `HostProvider` 增加可选 `openLocalPath?: (target: { projectId: string; branch?: string; runId?: string }) => Promise<void>`；
  - `apps/desktop/src-tauri` 仅基于本机已绑定配置解析对应目录（**绝不信任前端或服务端传入任意绝对路径**），支持通过本机默认文件管理器或配置的编辑器（Cursor / VS Code / Zed / Terminal）打开对应分支/Worktree；Web 端未注入该能力时自动隐藏按钮。
- **BYOK 常用模型厂商一键预设（`packages/blocks/src/console/settings-credentials.tsx` + `apps/api/src/settings/`）**：
  - 在「添加模型凭证」表单提供一键预设，按定稿填充推荐 `baseUrl` 和默认费率参考。

## 3. 验收标准

1. `ARCHITECTURE.md` 已同步更新新增 `approvalKind`、`flow_mode`、`run.steer` / `run.queue` 与 `capabilities` 字段。
2. `packages/protocol/fixtures/ws-messages.json` 覆盖全部新增 WS 消息与字段，TS（Zod）+ Rust（serde）双向契约测试全绿。
3. `crates/runner` 单测覆盖：
   - Permission Diff 预览提取、拒绝 `note` 与 `agent_question` 答案回传；
   - `steer` / `queue` 指令幂等处理；
   - mock 额度上限识别 → 等待短时 reset → 自动续跑，以及等待期间收到 `run.cancel` 立即终止。
4. `apps/api` 单测覆盖：
   - 三类审批卡片创建、附言拒绝、多选回答与跨空间越权拦截；
   - `flowMode` 三档合法性校验与 `runs.steer` / `runs.queueFollowUp` 非 `running` 状态拒绝。
5. `apps/desktop`：`cargo check` / `cargo test` 通过，且打开本地路径校验拒绝未绑定项目或非法路径注入。
6. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 全绿。
