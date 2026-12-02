# Bot 与自动化

[架构总览](../ARCHITECTURE.md)

## 从本机 runner 到常驻 AI 队友与云端 sandbox

- **大脑在 Bun 控制面，本机之手在 Rust runner**：Bot 持续对话、Memory、Routines、非阻塞审批策略、IM 渠道网关和云端编排全部内聚在 `apps/api`（Bun + Hono + 朴素 TS 状态机）；`crates/runner`（Rust）专注本机常驻、Git Worktree 隔离、`.kipivo.toml` 检查、进程组强杀以及通过 **ACP（Agent Client Protocol）** 统一驱动本机订阅 Agent。
- **从工单向 Bot 持续对话平滑演进**：`bots` 与 `messages` 承载持久队友身份与连续对话，现有 `runs` 保持不变并作为 Bot 派生的后台 Proof-of-Work 执行单元；干活与待审批卡片均不阻塞继续对话。Bot 支持 `cloud_pi`（云端 Pi + BYOK）与 `runner_executor`（通过 `/ws/runner` 远程调用桌面端在线 `kipivod` 的本机订阅 AI）双模式，Mobile / Web / IM 均可无缝调度桌面端 AI 工作。Memory 仅作为上下文注入，绝不赋予权限或绕过审批。
- **云端 sandbox**：`runners.kind` 区分 `local` 与 `sandbox`。控制面按项目绑定、在线状态和能力派发，run 状态、用户审批、事件续传和 Artifact 契约保持一致。云端节点复用 runner 协议，在隔离的持久化容器/微虚拟机内准备环境与浏览器（支持人工接管登录/CAPTCHA），再执行同一套检查和审核合并约束。

## Bot 对话和审批

- `bots` 保存 Space 内的 Bot 配置。`messages` 按 Bot 记录连续对话，包含用户消息、后台 run 卡片、审批卡片和定时报告。Bot 归档后停止接收新消息，历史任务和 run 保留来源引用。
- 一次后台派活在同一事务中写入来源消息、task、run 和对话卡片。`runs.bot_id` 与 `runs.message_id` 指向来源。Bot 对话和 Activity 通过现有 workspace SSE 主题刷新详情，运行步骤沿用 run 主题。
- `project_path_rules` 保存项目的敏感路径 glob 和最低审批角色。相同变更命中多个规则时采用最高角色要求，任一强制人工规则都会开启人工审批。
- `approvals` 保存具体操作、目标、决策及有效期。`approval_rules` 在 Space 内按操作目标精确表达 `allow` 或 `block`。硬性 `block` 优先，`ask` 产生审批卡片，`never` 放行其余操作，`auto` 使用无工具且受现有预算控制的评估器判断用户意图，失败或不确定时采用 `ask`。工具调用字段只作为不可信数据提供给评估器。无人值守产生的未决审批默认有效 30 分钟。
- 每次批准重新校验归属、当前状态和操作快照。合并沿用审核时的 `head_sha` 和截断确认，Project → Task 的合并入口也遵守 Bot 审批策略。审批推送只携带用于导航的标识符。
- 协商 `approval_requests` 后，Runner 可为 ACP 的权限请求发出 `run.approval_request`，控制面按 run 与请求标识去重，并通过 `run.approval_decision` 返回单次决定。Runner 将批准绑定到等待中的 ACP 权限请求，使用 `allow_once`。Agent 自身未交给宿主的工具操作依赖该 Agent 的权限设置。部署时先升级控制面。
- 运行中审批可关联独立 Run 或 Bot Run。`shell_command` 和 `external_action` 可携带有界上下文、Diff 预览与截断标记。`agent_question` 接收结构化答案，`plan_review` 保存安全渲染的 Markdown 方案。控制面按审批种类校验、持久化 `note` 和 `answers`。计划与问题必须由用户回答，Go 不授予后续工具权限，「始终允许」沿用 Workspace 精确目标规则。ACP v1 权限响应仍只返回协议允许的选项或取消，拒绝附言由 Runner 排入同一会话的下一轮。
- `runs.flow_mode` 缺省 `run`。`analyze_then_do` 先分析、澄清再执行。`wait_for_go` 在可强制只读的规划阶段暂停，经人工 Go 后进入可写执行；打回后留在规划阶段。能力按具体 executor 声明，能力缺失时拒绝不受支持的模式。等待方案和运行中输入期间 Run 保持 `running`，取消和总超时继续有效。
- 终端审批的 `source` 为 `terminal_hook`，沿用工作区审批归属和决定字段。请求按 `(runner_id, request_id)` 幂等存储，使用短租约。支持并发回调的本机宿主以原生决定回调参加抢答，本地获胜将卡片置为 `resolved_locally`。普通同步 Hook 在 Away 开启时短暂等待远端，超时或离线关闭请求或等待租约失效，再交还原终端审批。Antigravity 仅提供配置目录探测。Away 不影响 Kipivo 派发的 Run。
- 通知和键盘快捷审批发出审批 ID 与动作枚举。服务端再次校验归属、待决状态、租约与类型。截断 Diff 及结构化提问进入完整审批。Android 使用 Expo 后台动作，iOS 原生通知动作要求系统认证后再访问原有 SecureStore 会话，保持钥匙串可访问等级。通知载荷只含路由和审批标识符。

## Bot 运行时

- `runner_executor` 默认复用本机 Runner。选择首选 Runner 时，Run 记录该 Runner 并等待其上线。选择 Sandbox Computer 时，由 Computer 的专用 Runner 执行。两个入口都保留标准 Run 事件、检查、Diff 和审批。
- `cloud_pi` 的对话轮次和回复由控制面持久化。轮次按 Bot 串行执行。模型只接收该 Space 的参考上下文，通过受控工具申请后台 Run。工具操作先校验当前审批规则，再在事务中保存结果与幂等记录。前端通过既有 SSE 失效和查询读取流式回复。
- 云端 Bot 可通过 `spawn_subagent` 非阻塞地派生同 Workspace 的 Runner 子任务。子任务继承父 Bot 的权限、预算上限和审批策略，保留来源消息、可选标签及实际 Executor/模型。只有来源轮次仍有效时，子 Run 的终态摘要才回到父对话。对话可单轮覆盖 Executor/模型。

## Routines、Memory 与 IM

- `routines` 用 cron 和 IANA 时区描述触发时间。持有按数据库命名的 Redis 锁的低频调度器推进 `next_run_at`，同时事务化创建消息和 run。`in_chat` 复用对话上下文，`alongside` 独立执行提示词并向原对话和手机报告结果。结束时间按触发点计算。
- 项目可配置同 Workspace 的 Reviewer Bot。Run 进入人工审核时，可从有界 Diff 和检查结果异步生成 `ai_review`。预审模型无工具，超时或失败不影响人工审批。用户提交打回反馈时，控制面保存待确认的 `memory_suggestions`，由用户编辑后显式接受，才写入该 Workspace 的 Memory 或 Skill。
- `memories` 以 Space 为归属边界。Bot 的提示词只包含该 Bot 的私有记忆、在该 Space 显式共享的记忆以及该 Space 的 Skill。提示词将这类内容标记为参考，工具与合并审批继续由控制面按归属和规则决定。
- IM 使用 Telegram、Slack、Discord 和飞书适配器注册表，通过 `POST /channels/:provider/webhook` 接收平台请求，保留 Telegram 原地址。适配器按配置启用并验证签名或共享密钥，投递事务用 `(provider, update_id)` 去重。绑定码按平台限定并一次性兑换，绑定当前 Space 所有者、Bot、频道与授权的平台账号。审批校验原卡片、绑定账号、Bot 与审批状态。截断 Diff 必须到 Kipivo 审阅后批准。
- Telegram 保留只接受绑定账号消息的行为。Slack、Discord 和飞书的绑定账号可以正常提问、派活及审批。群聊外部成员只有显式提问命令或提及 Bot 才进入受控路径。Cloud Bot 使用本次问题和固定问答指令，禁止加载历史、Memory、Skill 和工具。Runner Bot 把带不可信标记的问题转交 Workspace 所有者，只有所有者能另行派活。外部提问的回复与回执按原绑定单独投递。解绑后取消待投递的回复。
- 混合渠道按平台独立投递。Slack 使用 `SLACK_BOT_TOKEN`、`SLACK_SIGNING_SECRET`、`SLACK_BOT_USER_ID`。Discord 使用 `DISCORD_BOT_TOKEN`、`DISCORD_PUBLIC_KEY`、`DISCORD_APPLICATION_ID`，通过 `/kipivo_link` 和 `/kipivo_ask` Application Commands 交互。飞书使用自建应用的 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ENCRYPT_KEY`、`FEISHU_VERIFICATION_TOKEN`，可用 `FEISHU_BOT_OPEN_ID` 识别显式提及。飞书事件与新版卡片回调按原始字节验签，地址校验仅回显通过 Verification Token 认证的 Challenge。
