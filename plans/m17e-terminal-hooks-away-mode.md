# M17E：终端 Agent Hooks（`Away` 离开模式）、锁屏快捷审批与多账号目录探测

> **执行顺序**：Wave 2 · 第 5 个（紧接 M17D 之后）。
> **前置条件**：M17D 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`crates/cli/src/` 与 `apps/api/src/push.ts`。
>
> **安全与隐私红线**：
>
> - **绝不上报工具输出（Never the output）**：终端 Hook 仅采集工具名称、受截断的输入参数/Diff 预览、提问/方案文本与项目元信息，**严禁将终端完整输出、命令标准输出或本机环境变量上报至控制面**。
> - **零明文密钥入配置**：Hook 脚本仅调用本机 `kipivo` 二进制，由二进制直接读取权限为 `0600` 的本机凭证（`~/.kipivo/credentials` 或系统钥匙串）；登出或吊销 `runner_token` 后 Hook 自动无感旁路，不影响终端原样使用。
> - **故障与离线安全降级（Fail-open to terminal）**：若 `Away` 模式关闭、控制面不可达或请求等待超时，Hook 必须快速退出并交还给原终端交互；无人值守批处理调用（如 `claude -p` / 非交互 SDK 调用）自动检测并直接放行。
> - **哪边先答算哪边**：用户在原终端直接回答后，本机 Hook 立即通知控制面将对应远端审批/提问标记为已处理（`resolved_locally`），防止重复操作。
> - 锁屏通知快捷操作仅携带审批标识符与动作枚举，服务端二次校验归属、当前 `pending` 状态与截断确认规则（截断 Diff 严禁在锁屏一键盲批）。

## 1. 目标

让开发者无需改变平时在 Ghostty / iTerm2 / VS Code 终端里直接跑 Claude Code / Codex / Antigravity CLI 的习惯：只需开启 **`Away` 离开模式**，本机终端弹出的权限确认、多选提问与方案审批就会实时推送到 Kipivo 桌面端与手机锁屏通知，在外一键答复并无缝回传原终端继续执行。

### 实施定稿

- 按实际宿主能力开放。支持并发回调的宿主保留本地审批入口，本地先决定时以幂等 `resolved_locally` 关闭远端卡片。Codex CLI 等普通同步 Hook 在 Away 开启时仅限时等待远端，关闭或失效待决卡片后再交还原终端。Antigravity CLI 仅支持配置与账号目录探测。
- Android 用 Expo 后台通知动作处理允许、Go 和拒绝。iOS 原生通知动作要求系统认证，保持 SecureStore 既有锁屏保护和 Expo config plugin 兼容。截断或需选项答案的审批仅打开完整审批。
- 终端通道用受控 HTTP 端点和短租约，避免依赖长驻 Hook 进程或新增连接轮询。WS 仅传账号 profile 标签，配置目录始终留在本机。

### 并发宿主接入

宿主为每次原生交互生成 UUIDv7，用 `kipivo hook-relay --agent <agent> --host-callback` 并通过 stdin 提交 `interactive: true`、`request_id` 和 `tool_name`。原生提问与方案可提供 `kind: "agent_question"` 和 `questions`，或 `kind: "plan_review"` 和 `plan_markdown`。宿主持有本地审批入口，并等待 `state: "decided"` 的远端决定。原生入口先收到回答时，以相同 UUID 调用 `--host-callback --resolved <request_id>`，忽略后续远端结果，收到 `state: "remote"` 时采用已被领取的远端决定。终端或 SDK 无可信交互标志时沿用原生审批。同步 Hook 配置不使用此回调入口。

账号目录以 `hooks install --agent <agent> --dir <directory>` 显式登记，标签取本机目录名。Runner 下次握手后才向控制面提供该标签。未公开结构化额度信息的适配器省略额度提示。Ghostty 精确聚焦需要支持 TTY 查询的 1.4 或更新版本及 macOS Automation 授权。

## 2. 交付清单（施工级明细）

### 2.1 本机 Agent Hooks 管理与 `Away` 模式（`crates/cli` + `crates/runner`）

- **CLI 命令（`crates/cli/src/hooks.rs`）**：
  - `kipivo hooks install [--agent claude|codex|antigravity|all] [--dir <path>]`：
    - 安全合并写入对应 Agent 的本地配置目录（如 `~/.claude`、`~/.codex`、`~/.gemini/config` 或自定义多账号目录如 `~/.claude-*`、`CODEX_HOME`），**完整保留用户既有其他设置**；
    - 写入的 Hook 命令仅指向本机 `kipivo hook-relay` 子命令，不含任何 token 或明文配置；
  - `kipivo hooks remove [--agent ...]`：精准移除 Kipivo 注入的 Hook 项，无损恢复原配置；
  - `kipivo hooks status`：列出已接入的 Agent 配置目录、Hook 健康状态与当前 `Away` 开关状态。
- **`Away` 离开模式开关（`kipivo away on | off | status` + Desktop 托盘/顶栏开关 + 控制面同步）**：
  - `Away` 关闭：终端自启 Agent 的 Hook 立即无感放行，照常在终端交互（注：从 Kipivo 主动派发的后台 Run 仍照常走远端审批，不受 `Away` 关闭影响）；
  - `Away` 开启：Hook 通过本机 `kipivod`（或直连控制面 `runner_token` 鉴权端点）将终端弹出的 Permission / Question / Plan 请求上报控制面并阻塞等待决定；若期间用户在终端本地抢先回答，Hook 监听本地取消/完成事件并同步撤销远端待决卡片；控制面不可达或超时自动降级回终端。

### 2.2 控制面外部终端会话审批通道（`packages/protocol` + `apps/api` + `packages/blocks`）

- **Schema 与协议（`approvals.ts` + `ws.ts` + `db:generate`）**：
  - `approvals` 新增可选 `source: enum ('run' | 'terminal_hook')`（默认 `'run'`）、`terminalMeta: jsonb?`（如 `{ agent, projectName, terminalApp?, sessionLabel? }`，不含敏感环境变量或输出）；
  - `approvalStatus` 新增 `'resolved_locally'`（原终端抢先回答时由 Runner 回报消单）；
  - 新增 WS 消息或 `runner_token` 受控端点承载终端 Hook 请求、决定回传与本地抢答消单（本期选用 HTTP。WS 账号 profile 扩展同步更新 `packages/protocol/fixtures/ws-messages.json` 并通过 TS/Rust 双向测试）。
- **收件箱视图与快捷键盘流（`packages/blocks/src/console/` + `apps/desktop`）**：
  - Console Activity / 收件箱统一展示「Run 审批」与「终端 Hook 请求」（清晰标注来源 Agent、设备与项目）；
  - Web / Desktop 支持全局快捷审批：`⌘/Ctrl + Enter` 批准收件箱顶部非截断请求、`⌘/Ctrl + 1` 与 `⌘/Ctrl + 2` 在「收件箱 / 任务」间瞬切；
  - Desktop 通过 `HostProvider` 可选能力支持点击终端来源卡片**一键聚焦跳回对应的 Ghostty / iTerm2 / Terminal 窗口**（仅在 macOS 宿主层实现，零平台分支进入 `packages/blocks`）。

### 2.3 锁屏 / 通知栏快捷审批（`apps/api` + `apps/mobile` + `apps/desktop`）

- **Mobile Actionable Notifications（`apps/mobile/src/notifications.ts`）**：
  - 注册 Expo Notification Categories：
    - 权限/方案审批类通知附带 **`允许 / Go`** 与 **`拒绝`** 快捷按钮（不需打开 App 即可直接调用后台 `approvals.decide`；若是截断 Diff 或多选提问则点击直达对应审批卡片页，绝不盲批）；
  - iOS 设置时间敏感（Time-Sensitive）级别，Android 使用高优先级审批通知渠道。
- **Desktop 原生通知**：Tauri 桌面通知同样支持点击直达对应审批项及快捷放行（受 `Away` 与系统权限保护）。

### 2.4 多账号配置探测与本地仓库目录自动扫描（`crates/runner` + `crates/cli` + `apps/desktop`）

- **多账号 Agent 目录探测（`crates/runner/src/probe.rs`）**：
  - 支持扫描用户显式配置的多个 Agent 目录（如 `~/.claude`、`~/.claude-work`、`CODEX_HOME`），向控制面上报可用的账号 profile 标签与（若本机 CLI/状态文件公开提供、不含密钥的）剩余额度提示，派活时可直接选择使用哪个账号 profile。
- **本地仓库目录扫描辅助绑定**：
  - `crates/runner` / Desktop 新增按用户选定根目录（如 `~/Projects`）扫描一级/二级 Git 仓库列表并展示 remote 状态的只读能力，方便在桌面端「绑定本地仓库」界面一键勾选绑定多个项目，仍严格遵守 `local_path` 仅由本机解析与 `repo_url` 一致性校验的安全边界。

## 3. 验收标准

1. `ARCHITECTURE.md` 已同步更新 `terminal_hook` 审批来源、`resolved_locally` 状态与 Hook 隐私边界（绝不上报输出与密钥）。
2. 终端 Hook HTTP 走 mock 端到端测试，`packages/protocol/fixtures/ws-messages.json` 覆盖账号 profile 握手与派发，TS（Zod）和 Rust（serde）双向测试全绿。
3. `crates/cli` 与 `crates/runner` 单测覆盖：
   - `kipivo hooks install / remove / status` 幂等写入与无损还原 JSON/TOML 配置（不破坏用户既有字段）；
   - `Away = off`、控制面不可达、非交互模式（`-p`）三种场景均快速放行回终端；
   - Hook 上报 payload 断言不含敏感输出与 `runner_token`；
   - 本地仓库扫描与多账号目录探测单测通过。
4. `apps/api` 单测覆盖：`terminal_hook` 审批创建、远端决策回传、原终端抢答转 `resolved_locally` 幂等、截断 Diff 拒绝快捷盲批与跨空间越权拦截。
5. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
