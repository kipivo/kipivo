# Kipivo 架构

Kipivo 将任务派给 runner 执行，把执行事件、检查结果和 Diff 交给用户审核。控制面持久化任务、执行进度和审批意图，runner 负责在绑定的仓库中执行、检查和合并，客户端使用同一套协议读取结果。

## Monorepo 依赖与职责

箭头表示源码依赖方向，同层应用互不依赖。

```mermaid
flowchart TD
  shells["apps/web · apps/desktop"] --> blocks["packages/blocks"]
  blocks --> ui["packages/ui"]
  blocks --> i18n["packages/i18n"]
  blocks --> client["packages/client"]
  blocks --> protocol["packages/protocol"]
  docs["docs"]
  mobile["apps/mobile"] --> client
  mobile --> i18n
  mobile --> protocol
  client --> protocol
  i18n --> protocol
  api["apps/api"] --> protocol
  api --> db["packages/db"]
  tools["服务端脚本与测试"] --> db
  db --> protocol
  api --> env["packages/env"]
  db --> env
  webServer["Web 服务端与开发代理"] --> env
  cli["crates/cli"] --> runner["crates/runner"]
```

- `protocol` 是 TS 契约的唯一来源，包含 oRPC contract、Zod schema、错误码、状态转移表和 Runner WS fixtures。`client` 提供平台无关的 SDK、SSE 失效监听和 TanStack Query hooks。两者都禁止使用 Node、Bun 或 DOM 专属 API，共享包按源码直接引入。
- `i18n` 管理三端文案和协议错误码映射。`ui` 管理纯 Web 原子组件与 Tailwind v4 `@theme` tokens。`blocks` 组合控制台业务区块，通过 `HostProvider` 获得平台能力。Mobile 使用原生 UI，复用 `protocol`、`client` 和 `i18n`。
- Web 和 Desktop 的下拉选择复用 `@kipivo/ui` 的 Base UI Select 或 DropdownMenu。表单通过 Select 的命名输入提交；`.oxlintrc.json` 禁止这两端及其共享 UI 源码使用原生 `<select>`。
- Web 承载官网、浏览器登录及控制台。Desktop 是 Tauri 2 薄壳，复用控制台，负责系统集成和守护进程生命周期。Mobile 优先覆盖原生使用路径，从新建 Bot、派任务到接收通知、查看结果和审批。组件与业务区块在 Web 控制台中验证，避免维护独立预览应用和第二套 Vite 工具链。
- `docs` 是位于仓库根目录的独立静态文档站（`https://docs.kipivo.com`），与主站统一使用 TanStack Start + Vite + Tailwind v4 技术栈，并集成 Fumadocs（`fumadocs-core`、`@fumadocs/base-ui`、`fumadocs-mdx`）进行 MDX 渲染、静态预渲染（SSG）与客户端离线全文搜索，提供 `/en/...` 与 `/zh/...` 双语文档。拆分为独立应用的原因：文档随功能演进持续增长且以 MDX 内容为主，独立为静态子域后可零服务端运维部署，不增加自托管与 Railway Web 容器的体积和构建负担，也不触发控制面与 E2E 回归；`docs` 不引用 `blocks`、`client`、`protocol` 或 `apps/api`，并在 `.oxlintrc.json` 强制校验。
- Web 和 Desktop 分别维护 TanStack Start 文件路由。`src/routes/(auth)/route.tsx` 定义登录布局，`src/routes/(console)/console/route.tsx` 管理控制台布局与会话。两端使用相同的 `/console` 入口、`/console/workspaces/$workspaceId/...` 路径与 UUIDv7 参数校验。既有工作区书签和通知链接重定向到规范路径，保留查询参数和片段。`blocks` 提供控制台视图、`ConsoleHost` 和导航接口，两端注入会话、平台能力与路由适配器。业务数据通过 `client` 访问 API。Web 由 Start 渲染官网与法务页并处理浏览器登录与原生客户端的 PKCE 授权页。Desktop 使用 SPA Mode，将预渲染的 `dist/client/index.html` 与同源静态资源打包进 Tauri，原生调用在客户端 hydration 后启动。
- `apps/api` 是 Bun 控制面，在应用内管理 Auth、RBAC、业务查询、事务编排和 Redis。PostgreSQL 持久化业务状态，Redis 负责在线 TTL 与实时失效信号。所有用户查询和变更均校验 workspace 归属。
- `crates/cli` 和 `crates/runner` 构建为单一 `kipivo` 二进制，常驻模式为 `kipivod`。Runner 管理 WS、worktree、executor、检查、Diff 和本地事件 spool。Desktop 的 `src-tauri` 独立于根 Cargo workspace。
- **共享包三层准入原则**：新增包须有 ≥2 个真实使用方或明确的依赖、体量隔离需求，并明确归属以下一层：
  1. **纯平台无关层**（`protocol`、`client`、`i18n` 等）：零 Node/Bun/DOM 依赖，三端与 API 通用；
  2. **Web 专属渲染层**（`ui`、`blocks` 及后续领域渲染包）：仅给 Web/Desktop 消费，`apps/mobile` 严禁依赖，并在 `.oxlintrc.json` 强制校验。
  3. **服务端基础层**（`db`）：`@kipivo/db` 为控制面、迁移任务和服务端测试工具提供 Bun SQL 连接工厂、Drizzle schema 和迁移历史。应用决定连接生命周期。数据库生成和迁移由 `bun --filter @kipivo/db db:generate` 和 `bun --filter @kipivo/db db:migrate` 执行。

### 环境配置

`@kipivo/env` 是服务端基础层的纯 Zod 解析器，由 DB、API 与 Web 服务端共用。各调用方在自己的 `env.ts` 声明 schema，通过显式输入读取已声明的变量。错误仅包含字段名。API 在初始化依赖前解析配置，将结果传给业务模块。数据库迁移只解析数据库配置。Web 运行时配置经 TanStack Start 的服务端入口读取，浏览器与 Mobile 分别通过显式的 `VITE_*` 和 `EXPO_PUBLIC_*` 字段获取公开配置。测试通过普通对象传入配置。部署变量按自托管与 Railway 文档配置。

### 控制面 HTTP 与客户端

`createHttpApp` 接收已初始化的依赖并装配 Hono 路由。Bun 监听器提供可信代理地址、流式响应超时配置和 Runner WebSocket 升级。oRPC 契约记录调用方身份和限流类别，业务权限继续由 API 校验。Run 服务负责查询、创建与派发，并在提交事务后发出失效通知和唤醒 Runner。TypeScript SDK 在 React Query 之外提供 Run 事件分页和跟踪，通过 SSE 失效通知和 RPC 游标恢复进度。

`i18n` 使用 Paraglide 从英中 JSON 生成消息函数，Turbo 在三端构建和检查前编译。各宿主通过独立的 `LocaleProvider` 决定语言，消息显式接收 locale。Web 从当前请求的 Cookie 和 `Accept-Language` 初始化，Desktop 由宿主持久化，Mobile 默认跟随系统语言。

Web 和 Desktop 通过 `ui` 复用文档壳的跳转链接、未找到提示和语言页脚。Web 的 `(auth)` 与 `(console)` 布局挂载浏览器会话和语言偏好控件。`(marketing)` 与 `(docs)`（法务页 `/$lang/privacy`、`/$lang/terms`）使用路由参数选择语言，无需加载会话；Web 的 `/docs` 与 `/$lang/docs` 保留兼容跳转，直接重定向到独立文档站（默认 `https://docs.kipivo.com/{locale}`，可通过 `KIPIVO_DOCS_URL` 覆盖）。Web 的 `/` 始终服务公开落地页，已登录访客访问 `/` 不再被强制重定向至 `/console`（避免登录后无法回看官网、下载入口和安装命令）；页面仅按会话态切换导航与 CTA 指向 `/console` 并隐藏登录表单，同时对已登录响应返回 `Cache-Control: no-store` 且不预取工作区数据。主动在登录表单提交登录或直接访问 `/console` 时，入口优先自动跳转至默认工作区（`isPersonal` 个人工作区，缺失时取列表首个；Web 服务端预取工作区列表后直接重定向以消除中间选择页，Desktop 与客户端导航加载后替换跳转，工作区为空或预取失败时回退到工作区页，切换与新建通过侧栏 `WorkspaceSwitcher` 完成）。无论是否登录，访问落地页、法务页和登录页均无需下载控制台交互代码或 RPC 客户端。Desktop 的 `/` 继续直接进入控制台入口。

## 数据模型

UUID 主键由应用以 `Bun.randomUUIDv7()` 生成，Better Auth 采用同一策略。

文件内容由 API 的存储适配器保存。单机可通过 `KIPIVO_STORAGE_DIR` 覆盖默认目录，配置 `KIPIVO_STORAGE_BUCKET` 后使用 Bun S3 客户端及其 `S3_*` 连接配置，可通过 `KIPIVO_FILE_MAX_BYTES` 下调单文件上传上限。元数据和工作区归属持久化在 PostgreSQL。上传需要工作区授权，下载由控制面流式返回。存储键由控制面生成，文件名仅用作显示与下载。Runner 仅能拉取自己当前执行的 Run 所关联的附件，附件存入 Git 仓库外的 Run 目录。自动化检查和产物配置均从 `base_sha` 读取。`.kipivo.toml` 可用 `artifact = "reports/preview.pdf"` 指定一个预览产物，Runner 从本次 Run 的快照提交读取普通 Git 文件。超过内联上限且仍在上传限额内的完整 Diff 同样存入对象存储。大体积原始日志也沿用授权产物上传与下载。每个 Run 可通过 `POST /api/runner/runs/:runId/preview-assets` 上传最多 10 张不超过 5 MiB 的 PNG、JPEG 或 WebP。文件以 `kind: preview_asset`、`run_id` 和空 `artifact_kind` 保存。单条 `visual_preview` JSON 清单持有成对的前后文件 ID，服务端核对每个 ID 归属本次 Run。全局维护周期按过期时间分批回收文件。对象删除成功后才删除元数据，失败的对象稍后重试。Run 产物记录保留，过期文件引用清空。

文件库通过 `files.list` 按 Workspace 和文件类型分页，`files.delete` 在锁定文件行后先删除对象。成功后清理附件引用、Run 产物文件引用和视觉预览清单。存储失败时保留元数据与引用，登记到既有到期回收流程重试。Web 与 Desktop 共用 `/console/workspaces/$workspaceId/files`，Mobile 从 Discover 打开文件库。

MCP 服务器凭证经加密后保存到 API 数据库，并绑定账号和服务器 ID。注册信息可限定在指定工作区可见。控制面仅通过 HTTPS 连接配置的远端地址，禁用重定向，连接前校验 DNS 返回的所有地址并使用其中已校验的 IP 建连，同时以配置的主机名校验 TLS。GitHub 连接复用官方远端 MCP，凭证绑定当前工作区。Bot 启用某个服务器后才能发现和调用它，调用经过现有审批和精确的允许／阻止规则，外部工具输出始终作为不可信数据。Skill 可按账号范围或指定工作区保存，Bot 生成的 Skill 限于原工作区。

| 表                        | 职责与关键约束                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workspaces`              | 业务数据的归属边界。首次登录幂等创建个人空间，`is_personal = true` 的部分唯一索引约束每个账号最多一个。团队空间无此限制。`owner_id` 记录主所有者和后台运行预算归属。                                   |
| `workspace_members`       | `(workspace_id, user_id)` 唯一。成员角色为 `owner`、`maintainer` 或 `member`，允许多位所有者。                                                                                                         |
| `workspace_invitations`   | 按目标邮箱及角色发出七天有效的单次邀请。只保存令牌摘要。                                                                                                                                               |
| `runners`                 | 执行节点，包含 workspace、`kind`（`local` / `sandbox`）、可用 executor、并发上限和 `last_seen_at`。                                                                                                    |
| `projects`                | Workspace 下的仓库信息，包含 `repo_url` 和 `default_branch`。                                                                                                                                          |
| `runner_project_bindings` | 唯一键 `(runner_id, project_id)` 决定节点能为哪些项目执行。仅 runner 可用 `runner_token` 通过 `binding.link` 和 `binding.unlink` 管理自己的绑定，用户侧只读。库里的 `local_path` 仅用于展示。          |
| `tasks`                   | 项目下的任务标题、prompt 和 `open` / `closed` 状态，进度由最新 run 派生。                                                                                                                              |
| `runs`                    | 一次执行，记录 task、runner、executor、模型、分支、`base_sha`、`head_sha`、状态、摘要、错误码及时间戳。打回链通过 `parent_run_id` 与 `feedback` 记录。`model` 是由 executor 适配器解释的不透明字符串。 |
| `events`                  | 不可变追加事件流，`(run_id, seq)` 为联合主键，重传通过 `ON CONFLICT DO NOTHING` 幂等入库。                                                                                                             |
| `artifacts`               | Diff Patch、检查结果、原始终端日志 `raw_log`、视觉预览清单 `visual_preview` 和控制面预审 `ai_review`。单条文本上限 2 MB，超限截断并标记 `truncated: true`。                                            |

Better Auth 管理用户、会话、OAuth 绑定与短期校验数据，包括 Device Flow 插件所需数据。`runner_tokens` 存 `runner_id`、`token_hash`、`token_prefix` 与 `revoked_at`。签发时仅展示一次明文，用户可从 Web 吊销凭证。移动端通知通过 `push_tokens` 记录用户、平台及推送 token。

用户权限统一由 `apps/api/src/access.ts` 基于成员角色校验，覆盖 RPC、SSE、文件和 IM 回调。成员可发起任务并提交反馈，维护者可管理工作空间资产及审批，所有者负责成员和工作空间策略。工作空间至少保留一位所有者。主所有者经 `workspaces.transferOwnership` 显式向另一位现有所有者交接。空间仍有其他成员时，交接先于主所有者退出或注销。交接与成员变更写安全审计，个人 BYOK 和 MCP 凭证继续归原账号，交接会解除团队空间对原主所有者凭证的引用。注销账号会清除个人空间并移除团队附件、Run 输入和行级批注中的账号标识，团队内容继续归该团队。M21A 在维护窗口一次完成旧工作空间和所有者成员回填、索引替换及新版 API 切换。

### Bot 对话和审批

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

### Bot 运行时

- `runner_executor` 默认复用本机 Runner。选择首选 Runner 时，Run 记录该 Runner 并等待其上线。选择 Sandbox Computer 时，由 Computer 的专用 Runner 执行。两个入口都保留标准 Run 事件、检查、Diff 和审批。
- `cloud_pi` 的对话轮次和回复由控制面持久化。轮次按 Bot 串行执行。模型只接收该 Space 的参考上下文，通过受控工具申请后台 Run。工具操作先校验当前审批规则，再在事务中保存结果与幂等记录。前端通过既有 SSE 失效和查询读取流式回复。

### Routines、Memory 与 IM

- 云端 Bot 可通过 `spawn_subagent` 非阻塞地派生同 Workspace 的 Runner 子任务。子任务继承父 Bot 的权限、预算上限和审批策略，保留来源消息、可选标签及实际 Executor/模型。只有来源轮次仍有效时，子 Run 的终态摘要才回到父对话。对话可单轮覆盖 Executor/模型。
- `routines` 用 cron 和 IANA 时区描述触发时间。持有按数据库命名的 Redis 锁的低频调度器推进 `next_run_at`，同时事务化创建消息和 run。`in_chat` 复用对话上下文，`alongside` 独立执行提示词并向原对话和手机报告结果。结束时间按触发点计算。
- 项目可配置同 Workspace 的 Reviewer Bot。Run 进入人工审核时，可从有界 Diff 和检查结果异步生成 `ai_review`。预审模型无工具，超时或失败不影响人工审批。用户提交打回反馈时，控制面保存待确认的 `memory_suggestions`，由用户编辑后显式接受，才写入该 Workspace 的 Memory 或 Skill。
- `memories` 以 Space 为归属边界。Bot 的提示词只包含该 Bot 的私有记忆、在该 Space 显式共享的记忆以及该 Space 的 Skill。提示词将这类内容标记为参考，工具与合并审批继续由控制面按归属和规则决定。
- IM 使用 Telegram、Slack、Discord 和飞书适配器注册表，通过 `POST /channels/:provider/webhook` 接收平台请求，保留 Telegram 原地址。适配器按配置启用并验证签名或共享密钥，投递事务用 `(provider, update_id)` 去重。绑定码按平台限定并一次性兑换，绑定当前 Space 所有者、Bot、频道与授权的平台账号。审批校验原卡片、绑定账号、Bot 与审批状态。截断 Diff 必须到 Kipivo 审阅后批准。
- Telegram 保留只接受绑定账号消息的行为。Slack、Discord 和飞书的绑定账号可以正常提问、派活及审批。群聊外部成员只有显式提问命令或提及 Bot 才进入受控路径。Cloud Bot 使用本次问题和固定问答指令，禁止加载历史、Memory、Skill 和工具。Runner Bot 把带不可信标记的问题转交 Workspace 所有者，只有所有者能另行派活。外部提问的回复与回执按原绑定单独投递。解绑后取消待投递的回复。
- 混合渠道按平台独立投递。Slack 使用 `SLACK_BOT_TOKEN`、`SLACK_SIGNING_SECRET`、`SLACK_BOT_USER_ID`。Discord 使用 `DISCORD_BOT_TOKEN`、`DISCORD_PUBLIC_KEY`、`DISCORD_APPLICATION_ID`，通过 `/kipivo_link` 和 `/kipivo_ask` Application Commands 交互。飞书使用自建应用的 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_ENCRYPT_KEY`、`FEISHU_VERIFICATION_TOKEN`，可用 `FEISHU_BOT_OPEN_ID` 识别显式提及。飞书事件与新版卡片回调按原始字节验签，地址校验仅回显通过 Verification Token 认证的 Challenge。

## `runs` 状态机

| 从                | 到                | 触发与条件                                                                                                                                                                       |
| ----------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queued`          | `dispatching`     | 服务端向可执行该项目的在线 runner 派发 `run.start`。                                                                                                                             |
| `dispatching`     | `queued`          | runner 未及时回复 `run.accepted`，或已断线。                                                                                                                                     |
| `dispatching`     | `running`         | runner 回复 `run.accepted`。                                                                                                                                                     |
| `running`         | `awaiting_review` | Runner 回复 `run.finished{ok}`，Diff 和检查结果均已持久化，可选保存阶段耗时。Diff 非空、已截断，或为解决合并冲突而创建的子 Run。此类子 Run 必须等待人工审批。                    |
| `running`         | `completed`       | 同样要求 Diff 和检查结果均已持久化。仅当 Diff 的 `content.trim() === ""` 且 `truncated === false` 时自动完成，跳过合并审批。解冲突子 Run 始终待人工审核。检查失败仍展示。        |
| `running`         | `failed`          | runner 回复 `run.finished{error}`、执行超时或失联超过宽限期。错误码为 `executor_failed`、`timeout`、`runner_lost` 或 `binding_invalid`。                                         |
| `queued`          | `cancelled`       | 用户取消，服务端直接更新。                                                                                                                                                       |
| `dispatching`     | `cancelling`      | 用户取消。                                                                                                                                                                       |
| `running`         | `cancelling`      | 用户取消。                                                                                                                                                                       |
| `cancelling`      | `cancelled`       | runner 回复 `run.cancelled`，或失联超过宽限期。                                                                                                                                  |
| `awaiting_review` | `merging`         | 用户批准并选择本机合并交付 `deliveryMode: squash`，实际使用项目设定的合并策略。`head_sha` 与库中一致，Diff 截断时要求 `confirmTruncated: true`，并遵守既有审批策略。             |
| `awaiting_review` | `completed`       | 用户批准并选择 `deliveryMode: keep_branch`，应用相同审核校验，在事务内完成审批并保留本地分支。                                                                                   |
| `merging`         | `merged`          | runner 回复 `merge.succeeded`，可选保存合并耗时。                                                                                                                                |
| `merging`         | `awaiting_review` | 合并冲突、主 checkout 不干净、未处于默认分支或 runner 失联超过宽限期。分别记录 `merge_conflict`、`checkout_dirty`、`not_on_default_branch` 或 `runner_lost`，处理后可重新批准。  |
| `awaiting_review` | `rejected`        | 用户填写反馈并打回。同一事务中创建 `parent_run_id` 指向当前 run、携带 `feedback` 的新 `queued` run，从父 `head_sha` 继续。打回时可同事务保存 Diff 行区间批注，随反馈交给子 Run。 |

`protocol` 定义全部合法转移，UI 据此决定可用操作。`apps/api` 中唯一的 `transitionRun()` 以 `WHERE status = :from` 条件更新处理并发。`cancelling` 和 `merging` 持久化用户意图，runner 在线时立即下发，重连后补发。`failed` 和 `cancelled` 可在同一 task 下新建 run 重试。`completed` 可带反馈创建同一 task 的子 run，从原 run 的 `head_sha` 继续。本机子 run 定向到保有父分支的原 Runner。`runs.resolveConflict` 只允许从 `awaiting_review / merge_conflict` 创建同任务子 Run，并从最新默认分支开始、重跑检查、等待人工审核。父 Run 保持可供检查的审核状态。进入 `completed`、`merged`、`rejected`、`failed` 或 `cancelled` 后，runner 清理 worktree 并保留分支和 Checkpoint 引用。

## 通信链路

### Webhook 与外部 MCP 客户端

- `POST /webhooks/:triggerId` 按 `webhook_triggers.provider` 读取加密签名密钥，对原始请求体计算平台签名并使用恒定时间比较。无效签名统一返回 `401`。`webhook_deliveries` 用 `(trigger_id, delivery_id)` 唯一键拒绝重复投递。Generic 的签名输入是 UTF-8 投递 ID、一个点和原始请求体。GitHub 额外按原始请求体摘要去重，Sentry 使用该摘要作为投递 ID。密钥经 `KIPIVO_CREDENTIALS_SECRET` 加密，管理接口仅在创建和轮换时返回新密钥。
- Webhook 派发只采用明确标为不可信的事件输入和触发器模板，排除用户私有 Memory、设置与对话历史。`dispatch_source: webhook` 的 Run 仅派发给能验证执行器与检查均在隔离 Worktree 中运行的节点。`hello.capabilities.webhook_isolation` 按执行器声明该能力，`run.start.webhook_isolation` 标识需要隔离的任务。缺少能力的 Runner 不接收该指令，Runner 本机在启动前再次验证。合并与受控外部操作一律要求人工审批，默认 30 分钟后过期，仍保留 Workspace 的硬阻止规则。隔离执行器关闭工具网络、外部 MCP 和网页搜索，检查脚本采用同一隔离配置。Runner 探测隔离内的创建文件、隔离外的读写和本机网络，运行前复验。Webhook Run 不触发额外的云端预审。
- 外部 MCP 客户端以 Better Auth 官方 OAuth 2.1 Provider 走 Authorization Code + S256 PKCE。Web `/oauth/consent` 通过会话和 CSRF 校验显式确认客户端、Workspace 及 scopes。OAuth 数据表按官方插件 `1.7.28` 的七个模型迁移。客户端通过受限动态注册获取 client ID，访问令牌为 15 分钟有效的哈希存储不透明令牌。根目录 `/.well-known/oauth-authorization-server` 和 `/.well-known/oauth-protected-resource` 提供发现信息。
- `/mcp` 仅接受为该资源签发的 Bearer token，按授权 Workspace、有效所有权和 scope 校验每次调用。工具限定为 `list_projects`、`list_runs`、`get_run_diff` 和 `dispatch_task`。工具派发仅创建标准 Run，审批和合并保留在控制台。

### Issue 追踪器与 Prompt Links

- GitHub Issues、Linear 和 Jira 的入站事件沿用 M18 的验签、防重放和 Worktree 隔离要求。外部 Issue 与 Task 通过 `issue_links` 按项目、提供方和外部标识关联。回写走 `integrationFetch`，以 Run、状态和关联 Issue 幂等记录，并忽略自身回评事件。
- 外部回评默认关闭。Workspace `owner` 可按项目显式启用 `awaiting_review` 和 `completed` 回评，作为 M24 固定模板回写授权。维护者可以停用触发器，停用后仅 Workspace `owner` 可重新启用已配置回评的触发器。模板只含 Run 状态、检查结果摘要、Kipivo 链接与幂等标记。模型自由文本、Diff、私有上下文及凭证不进入模板。
- 按配置改状态或关单是人工合并确认的一部分，仅在 Run 已进入 `merged` 后执行。执行前核对外部状态与关联时保存的状态，检测到人工变更时挂起同步并保留远端状态。
- Desktop `kipivo://prompt` 和 Web `/dispatch` 生成的链接以项目 UUID 定位。手写 slug 须附 `workspace` UUID，按该空间内的 `projects.name` 派生 slug，仅接受唯一匹配。控制面按当前会话校验空间和项目归属，缺失、歧义或越权时拒绝。Web `/dispatch` 对可解析但超出应用长度限制的链接直接展示无效提示，并禁用缓存。Bun Web 与 Caddy 的传输上限为 320 KiB，使百分号编码后的链接有足够空间到达应用校验。Prompt Link 和 Mobile 系统分享仅预填草稿，实际派发必须由用户显式确认。
- Web 和 Desktop 复制 Prompt Link 时，按最终 URL 的 UTF-8 字节数及控制台跳转空间执行 8 KiB 预算，正文仍受 32,000 长度上限约束。超过 URL 预算时，只有用户主动复制才通过写限流的 `projects.createPromptLink` RPC 创建草稿快照，并生成 HTTPS `/dispatch?ref=...`。短链接失败时提示错误。
- `prompt_links` 仅保存高熵引用的 SHA-256 哈希与 AES-256-GCM 加密正文，并绑定 Workspace、项目和创建人。默认 7 天过期，使用现有凭证密钥轮换和低频维护清理，相关实体删除时级联清理。解析短链接时根据当前会话重新校验项目与 Workspace 成员资格，过期、不存在与越权统一返回不可访问。短链接正文不进入 URL、日志、遥测、运维视图或 Workspace 导出。
- Web `/dispatch` 和 `/console/dispatch` 禁止缓存并设置 `Referrer-Policy: no-referrer`。未登录时仅保留短链接引用，登录后解析并预填草稿。解析接口禁止缓存。链接打开、解析和预填均不创建 Task 或 Run。
- `webhooks.configureIssues` 仅接受 Workspace 所有者的会话请求。追踪器凭证沿用 Webhook 密钥加密及轮换，按触发器绑定。 `issue_outbox` 保存已提交 Run 状态的待回写记录，配置版本变化时跳过原记录。远端状态冲突或响应不明确时挂起回写，避免重复或覆盖人工操作。
- Android 已订阅进度的设备收到只含 Run、Task 和 Workspace 标识的通知信号，经当前会话重新读取 Run 后更新持久通知。Mobile 在账号和 Workspace 范围内缓存最近查看的任务与 Diff，并保留派活和打回草稿。草稿联网后由用户提交，注销清除本机副本。

### 客户端与控制面的业务读写

业务读写统一经 oRPC `/rpc`。事件通过 `listEvents({ runId, afterSeq })` 按游标增量读取。

语音转写通过 `GET /api/transcribe` 暴露当前会话和 Workspace 的能力，`POST /api/transcribe` 用同一会话鉴权与现有上传限流。临时音频受 10 MiB 上限和 MIME 白名单保护。控制面用 FFmpeg 在无网络协议的本机子进程解码有界 PCM 样本，验证实际音频时长不超过 120 秒，然后通过既有 HTTPS 出站校验发送给配置的 OpenAI-compatible 转写适配器。可使用 `KIPIVO_TRANSCRIPTION_API_KEY`、`KIPIVO_TRANSCRIPTION_URL`、`KIPIVO_TRANSCRIPTION_MODEL` 或有效的 Workspace BYOK 配置。结束即清理临时音频。Mobile 在能力关闭时隐藏录音入口，转写内容先回填草稿，由用户确认派发。

- Web 使用 Better Auth 邮箱密码和 Cookie session，配置 GitHub OAuth 后也可用 GitHub 登录。邮箱密码至少 12 个字符。`KIPIVO_ALLOW_SIGNUP=0` 或 `false` 关闭邮箱注册，`KIPIVO_ALLOWED_EMAILS` 可配置不区分大小写的邮箱注册白名单。已有账号可继续登录。Dev Login 仅限于非生产环境。`GET /api/auth/providers` 供登录页读取可用入口。
- M21B 为已启用 2FA 的账号区分登录方式。邮箱密码或 GitHub OAuth 完成身份验证后，只进入短时第二因素挑战。验证 Kipivo TOTP 或原子消费一枚恢复码后，服务端才签发正式会话。Desktop / Mobile PKCE 授权和 CLI Device Flow 确认都要求正式会话。Passkey 登录要求 `userVerification: "required"`，服务端验证 WebAuthn 签名及 UV 标志。通过验证后直接签发正式会话。
- 已启用 2FA 的账号关闭 2FA 或执行 `account.delete` 时，须验证当前密码和 TOTP 或一次性恢复码，或者完成新的 Passkey UV 验证。Passkey 重验证凭证绑定当前账号、会话与具体操作，短时有效且只可消费一次。恢复码加密存储并一次性消费。
- Desktop 和 Mobile 各自生成 `code_verifier`、`code_challenge` 和 `state`，在系统浏览器打开同源的 `/desktop-sign-in` 或 `/mobile-sign-in`。用户登录后确认授权。API 在 Better Auth 现有 `verification` 表存储绑定客户端类型与 challenge 的 code 哈希，有效期 60 秒。回跳地址分别为 `kipivo://auth/callback` 和 `kipivo-mobile://auth/callback`，仅传一次性 `code` 与 `state`。客户端校验 `state` 后将 code 与 verifier 提交到各自的 `/api/desktop/exchange` 或 `/api/mobile/exchange`。API 原子兑换一次性 code，Desktop 将返回的 Bearer session 存入系统钥匙串，Mobile 存入按控制面 origin 隔离的 `expo-secure-store`。
- CLI 使用 `kipivo login` 发起 Device Flow。用户在浏览器确认后，API 注册 runner 并签发 `runner_token`，供守护进程及 `kipivo link` 使用。Desktop 也可通过 `runners.register` 给自己托管的守护进程签发凭证。
- `kipivo auth login` 使用独立的 Device Flow 客户端。已登录的浏览器确认请求用途后，`/api/auth/device/token` 签发正常的 Better Auth 用户会话。用户凭证只存于权限为 `0600` 的 `user-session.json`，从账号安全会话列表或 `kipivo auth logout` 撤销。Runner 凭证继续使用 `credentials`。两类设备授权码限定各自的兑换端点，两类凭证分别用于用户 RPC/SSE 和 Runner 专有端点。日志与诊断不记录明文凭证，执行器环境白名单排除用户会话凭证。
- 终端复用 `workspaces`、`tasks`、`runs`、`listEvents`、`approvals`、`bots` 和 `messages` 的用户 RPC。终端沿用工作空间权限、审核 SHA、截断确认和结构化审批规则。运行跟踪通过 SSE 失效通知与 RPC 游标读取事件，连接异常时定期查询。CLI 工作空间选择由参数、环境变量、当前仓库绑定和本地默认设置依序解析。
- Runner 令牌可通过 `POST /api/runner/logout` 自行吊销。`binding.unlink` 仅删除当前 Runner 的项目绑定，并在有未完成的派发或执行时拒绝删除。CLI 修改时使用本机锁保护凭证、绑定和 worktree，支持明确的离线解绑。Runner 仍从本机绑定解析目录并核对 remote。
- 本地 CLI 支持目录扫描和预览、自检配置生成与显式本地试跑、shell 补全，以及 launchd 和 systemd 用户服务。Worktree 清理由本机实例锁、持久化 run 状态和 Git worktree 管理保护，保留活跃执行和待审工作树。

- `GET /api/workspaces/:workspaceId/export` 经用户会话校验 Workspace 所有权。`kipivo backup export` 使用独立的同源浏览器授权，由所有者逐次确认目标 Workspace。短时授权以随机秘密的摘要绑定请求，原子消费一次，作用域仅为当前 Workspace 的流式导出。Runner 凭证继续仅供现有 Runner 端点使用。CLI 在 Unix 上以 `0600` 创建归档文件。
- Workspace 归档与 Bot 模板按字段白名单构建。系统凭证、加密密文、OAuth token、Runner token、Webhook secret 均排除。归档保留对话 Markdown、Memory、Skills、Bot 配置和提示词的自由文本，并统一清理可识别的 Bearer、API key、token 与 PEM 私钥格式。归档提示用户妥善保管可能曾手动写入自由文本的个人秘密。

Desktop 登录页允许配置自托管控制面 origin。保存后重启应用以重新加载该 origin 的 HTTP 权限范围，钥匙串及本机 Runner 凭证按 origin 校验。

`GET /healthz` 并发检查 PostgreSQL 和 Redis，最多等待两秒。该端点公开，禁用缓存，仅返回依赖是否就绪。独立的 `GET /metrics` 仅在配置 `KIPIVO_METRICS_TOKEN` 后启用，校验 Bearer 凭证并返回聚合 Prometheus 指标。Railway 和自托管公网 Caddy 均返回 `404`。

### 控制面向客户端发送实时失效信号

控制面在数据库事务提交后通过 Redis Pub/Sub 广播 `workspace:<id>` 或 `run:<id>` 的无内容失效信号。高频 run 信号合并到 250 ms 窗口，终态变更立即发出。SSE 和 `/rpc` 共用 Cookie 或 bearer 鉴权，服务端逐个校验 topic 权限。

`client` 使用宿主注入的 `fetch` 读取 SSE 流。收到 run 信号后按游标追加事件，其余信号使对应查询失效。重连或回到前台时刷新活跃查询。

### Runner 主动反连控制面

`kipivod` 携带 `runner_token` 连接 `/ws/runner`。首包必须是 `hello`，服务端用 `welcome` 完成协议校验与续传协商。

| 方向         | 消息                                        | 核心字段和行为                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runner → API | `hello`                                     | `protocol_version: 1`、`runner_version`、`capabilities{executors[], max_concurrency, cleanup_push?, approval_requests?, attachment_pull?, checkpoints?, merge_strategies?, run_evidence?, interactive_prompts?, run_steer?, executor_features?, executor_profiles?, webhook_isolation?, changed_files?, labels?}`、`active_runs[{run_id, last_acked_seq}]`。`executor_features` 按 executor 声明 `flow_modes`、`questions?`、`steer?` 与 `queue?`。 |
| API → Runner | `welcome`                                   | 返回协议校验结果（不兼容时为 `protocol_incompatible`）、续传位置、可清理的终态 run 列表及协商的 `approval_requests?`、`interactive_prompts?`。                                                                                                                                                                                                                                                                                                      |
| API → Runner | `run.start`                                 | `run_id`、`project_id`、`prompt`、`feedback?`、`executor`、`model?`、`base_ref`、`parent_head_sha?`、`attachment_ids?`、`flow_mode?`、`profile?`、`webhook_isolation?`。隔离标志只下发给为该执行器声明该能力的 Runner。账号标签仅下发给已声明该标签的 Runner。仅对声明 `attachment_pull` 的 Runner 下发附件 ID，仅对声明所选执行流的 Runner 下发非默认 `flow_mode`。                                                                                |
| API → Runner | `run.cancel`                                | `run_id`。                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| API → Runner | `run.merge`                                 | `run_id`、审核通过的 `head_sha`、`strategy?: squash                                                                                                                                                                                                                                                                                                                                                                                                 | rebase | merge`。缺省为 squash，只有声明 `merge_strategies: true` 的 Runner 接收策略。 |
| API → Runner | `run.cleanup`                               | `run_id`。在终态清理对应 worktree 与本机事件记录。                                                                                                                                                                                                                                                                                                                                                                                                  |
| Runner → API | `run.approval_request`                      | `run_id`、`request_id`、`kind`、`target`、`description?`。声明 `interactive_prompts` 后可增加 `context?`、`patch_preview?`、`patch_truncated?`、`questions?`、`plan_markdown?`；问题与方案分别使用 `agent_question`、`plan_review`。目标仅供展示和策略匹配。                                                                                                                                                                                        |
| API → Runner | `run.approval_decision`                     | `run_id`、`request_id`、`decision`，声明 `interactive_prompts` 后可接收有界 `note?` 与 `answers?`。绑定到原请求。                                                                                                                                                                                                                                                                                                                                   |
| API → Runner | `run.steer` / `run.queue`                   | `run_id`、`steer_id` 或 `queue_id`、有界纯文本 `message`。仅向声明 `run_steer` 且具体 executor 声明对应能力的 Runner 下发。                                                                                                                                                                                                                                                                                                                         |
| Runner → API | `run.input_received`                        | `run_id`、`input_id`，确认同一活跃 Run 已接收输入。控制面保存用户输入记录，重连补发未确认记录，Runner 按 ID 去重。                                                                                                                                                                                                                                                                                                                                  |
| Runner → API | `run.accepted`                              | `run_id`、`branch`、`base_sha`。                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Runner → API | `events`                                    | `run_id`、`events[{seq, kind, payload}]`，每 100 ms 或 20 条发一批。                                                                                                                                                                                                                                                                                                                                                                                |
| API → Runner | `ack`                                       | `run_id`、已连续持久化的最大 `seq`。                                                                                                                                                                                                                                                                                                                                                                                                                |
| Runner → API | `artifact`                                  | `run_id`、`kind`、`content`、`truncated`、`file_id?`。新增 `raw_log` 与单条 `visual_preview` 清单。Runner 无法上报 `ai_review`。                                                                                                                                                                                                                                                                                                                    |
| Runner → API | `run.finished`                              | `run_id`、`outcome`（`ok` / `error`）、`head_sha`、`summary`、`error_code?`。支持 Checkpoint 的 Runner 可在成功时附带与 `head_sha` 一致的 `checkpoint_sha?`。可附带 `timings?`，包括 worktree、执行器和各检查的耗时。成功时可附带 `changed_files?`，包含 Git 变更范围的全部仓库相对路径，包括重命名的旧路径。                                                                                                                                       |
| API → Runner | `run.restore_checkpoint`                    | `run_id`、`target_sha`。仅下发给声明 `checkpoints: true` 的 Runner。                                                                                                                                                                                                                                                                                                                                                                                |
| Runner → API | `checkpoint.restored` / `checkpoint.failed` | 分别为 `run_id`、`restored_sha`、`branch` 和 `run_id`、`error_code`。                                                                                                                                                                                                                                                                                                                                                                               |
| Runner → API | `run.cancelled`                             | `run_id`。                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Runner → API | `merge.succeeded` / `merge.conflict`        | 成功含 `run_id`、`merged_sha`、可选 `timings?{mergeMs}`，冲突含 `run_id`、`error_code`。                                                                                                                                                                                                                                                                                                                                                            |
| 双向         | `ping` / `pong`                             | 心跳刷新 Redis `runner:online:<id>` TTL，`last_seen_at` 仅在连接或断开时写库。                                                                                                                                                                                                                                                                                                                                                                      |

- 以数据库驱动派发及补发。runner 上线、创建 run、打回、取消、批准及执行槽位状态变化时，定向唤醒相关 runner。根据项目绑定和 `dispatching + running < max_concurrency` 约束派发 `queued` 或重发 `dispatching`，并补发 `cancelling` / `merging` 指令。Runner 对同一 `run_id` 的指令幂等处理。
- Runner 可在 `hello.capabilities.labels` 上报最多 32 个标签，每个标签含 1–48 个小写英文字母、数字、连字符或下划线，以字母或数字开头。控制面将标签写入 `runners.labels`。旧 Runner 未上报时视为空集合。Runner 需同时满足项目、Bot 和任务的 `required_labels`，并保留原有项目绑定、执行器、隔离和并发条件。标签仅用于调度，执行指令字段保持原样。
- 按 `hello.capabilities.changed_files` 识别 Runner 上报的文件列表。旧 Runner 使用完整 Diff 产物解析路径。项目存在路径规则而文件范围未知时，须由所有者人工审批。修改或追加规则后，在批准前重新匹配。Webhook、硬阻止规则、费用与循环熔断不受智能评估结果影响。
- 排队耗时由控制面记录。耗时字段及 `hello.capabilities.run_evidence` 可省略，旧 Runner 保持原有流程。
- `runs.steer` 与 `runs.queueFollowUp` 仅接受归属当前 Workspace 且仍在 `running` 的 Run。实时插话交给支持当前轮次输入的执行器，排队输入由同一会话在当前轮结束后消费，最终只生成一次检查与 Diff。只有结构化额度错误携带有效的重置时间且等待不超过 6 小时时，执行器才发出等待状态并在同一 Run 自动重试一次，取消与总超时可中断等待。
- 事件先追加到 `~/.kipivo/runs/<run_id>/events.jsonl`，再发送。Runner 收到连续持久化的 `ack` 后清理对应记录，重连时从协商的确认序号之后重放。服务端按联合主键去重。新事件 `agent.message`、`agent.thought`、`tool.started`、`tool.completed`、`file.changed` 使用 `protocol` 中各自的负载契约，已有事件仍可重放。
- 终态清理推送给自报 `cleanup_push: true` 的在线 runner，`welcome.cleanup_run_ids` 覆盖离线和旧版 runner。先部署支持该能力的控制面，再升级 runner，使旧 runner 保持兼容。
- 断线立即把 `dispatching` 退回 `queued`。持有 Redis 分布式锁的控制面实例低频处理派发超时与超过 `RUNNER_LOST_GRACE_MS`（默认 10 分钟）的失联 run，按状态机规则让 `running`、`cancelling`、`merging` 分别进入 `failed(runner_lost)`、`cancelled`、`awaiting_review(runner_lost)`。
- 通过 `~/.kipivo/daemon.lock` 保证本机单实例。CLI 与 Desktop 共用权限为 `0600` 的 `~/.kipivo/credentials`，Desktop 优先探测和复用已有守护进程。
- 每种消息均在 `packages/protocol/fixtures/ws-messages.json` 中提供样例。修改协议时同步更新 fixtures，并通过 Bun 上的 Zod 校验与 Cargo 上的 serde 双向测试。

### 终端 Hook 通道

`POST /api/runner/terminal-hooks/away` 同步本机 Away 开关，`POST /api/runner/terminal-hooks` 登记短租约请求，`POST /api/runner/terminal-hooks/:requestId/{claim,close}` 获取决定或消单。这些端点使用本机 Runner 的 Bearer 凭证鉴权，只访问其 Workspace 和自身请求。同步 Hook 只能交还原终端，只有并发回调的宿主可以报告本机决定。`claim` 与本机消单在同一行加锁竞争，领取成功后才返回远端决定。本机宿主只应用已领取的决定。本机回调早于登记也能封住同一请求 ID。建立连接失败时立即交回终端。登记结果不明确且控制面不可达时，等短租约失效再交回终端。WS `hello.capabilities.executor_profiles` 只上报已配置的账号标签，`run.start.profile` 只传已协商的标签，Runner 本机查找目录。

## 本机安全边界与合并

- `run.start` 只允许协议表所列字段，禁止传入命令、环境变量或路径。服务端下发的消息禁止新增可执行字段。
- `local_path` 只从 runner 本机配置解析。执行前确认目录存在，且 Git remote 与 `projects.repo_url` 一致。校验失败返回 `binding_invalid`。
- Unix Desktop 从「项目」页打开系统目录选择器。原生宿主核对当前账号、工作区与本机 Runner，再与 CLI 共用仓库校验、`binding.link` 和本机配置写入流程。WebView 只发起选择并接收结果，Runner 凭证始终由原生代码读取。
- Desktop 经 `HostProvider` 注入打开本机 Worktree 的能力。原生端只接收项目、Run 和分支标识，按已绑定的本机配置、验证后的 Git remote 和 Git worktree 清单解析位置。仅打开匹配的目录，使用本机选择的编辑器或默认文件管理器。
- Hook 配置只调用本机 `kipivo`，凭证由 CLI 自行读取权限为 `0600` 的文件。上报从固定字段构造，禁止转发终端输出、工具结果、环境变量、绝对路径或明文凭证。没有可信交互会话标志时直接旁路。Desktop 聚焦终端仅使用本机登记的应用和 TTY，通过 macOS Automation 选中对应会话。仓库批量绑定默认扫描用户选择目录下两层，CLI 可指定深度并复用逐仓库校验。
- 每个 run 在 `~/.kipivo/worktrees/<project_id>/<run_id>` 执行。检查以及 `[preview]` 的前后命令和图像匹配规则均来自仓库在 `base_sha` 上的 `.kipivo.toml`。前图在基准提交的独立工作树生成，后图在 Run 工作树生成。预览只上传工作树内的普通图像文件，执行及上传均受超时和限额保护。为 run 和单项检查设置超时，超时终止整个进程组，输出按上限截断。Executor 环境变量走白名单，严禁传入 `runner_token`。
- 项目可选 squash、rebase 或 merge，缺省 squash。非 squash 只派发给支持合并策略的 Runner。Diff Artifact 对所有 run（包括打回后生成的子 run）使用 `git merge-base default_branch head_sha` 作为基准。收到 `run.merge` 后，runner 先确认 run 分支头与审核的 `head_sha` 一致。
- 合并目标是 `local_path` 的主 checkout 上的 `default_branch`。要求 checkout 干净且当前位于该分支，否则返回 `checkout_dirty` 或 `not_on_default_branch` 并保持原状。squash 将审核快照压为一个提交，merge 保留分支历史，rebase 重放分支提交。Runner 在隔离工作树准备候选提交，再核对审核 SHA 和主 checkout 并快进默认分支。本机 Git 引用记录已准备的候选提交，支持安全重试。冲突时中止并恢复主 checkout 原状，返回 `merge_conflict`。
- 产出有效提交时，Runner 可将提交写入 `refs/kipivo/checkpoints/<run_id>`。恢复请求校验工作区归属与项目/Bot 活跃状态，并按原 Runner 定向发送。Runner 校验 Checkpoint 指向 `target_sha`，在 `kipivo/restore/<run_id>-<suffix>` 分支和隔离 worktree 恢复，保持主 checkout 和默认分支原状。控制面将恢复分支和 SHA 写入 Bot 对话系统卡片。
- Wave 2 交付仅使用本机分支与本机合并。远程 PR/MR 交付留在 Backlog RFC。

## 从本机 runner 到常驻 AI 队友与云端 sandbox

- **大脑在 Bun 控制面，本机之手在 Rust runner**：Bot 持续对话、Memory、Routines、非阻塞审批策略、IM 渠道网关和云端编排全部内聚在 `apps/api`（Bun + Hono + 朴素 TS 状态机）；`crates/runner`（Rust）专注本机常驻、Git Worktree 隔离、`.kipivo.toml` 检查、进程组强杀以及通过 **ACP（Agent Client Protocol）** 统一驱动本机订阅 Agent。
- **从工单向 Bot 持续对话平滑演进**：`bots` 与 `messages` 承载持久队友身份与连续对话，现有 `runs` 保持不变并作为 Bot 派生的后台 Proof-of-Work 执行单元；干活与待审批卡片均不阻塞继续对话。Bot 支持 `cloud_pi`（云端 Pi + BYOK）与 `runner_executor`（通过 `/ws/runner` 远程调用桌面端在线 `kipivod` 的本机订阅 AI）双模式，Mobile / Web / IM 均可无缝调度桌面端 AI 工作。Memory 仅作为上下文注入，绝不赋予权限或绕过审批。
- **云端 sandbox**：`runners.kind` 区分 `local` 与 `sandbox`。控制面按项目绑定、在线状态和能力派发，run 状态、用户审批、事件续传和 Artifact 契约保持一致。云端节点复用 runner 协议，在隔离的持久化容器/微虚拟机内准备环境与浏览器（支持人工接管登录/CAPTCHA），再执行同一套检查和审核合并约束。

### Sandbox Computer 与浏览器接管

- 控制面在 `apps/api` 通过 `SandboxProvider` 管理持久 Computer。Docker 开发适配器为每个 Computer 使用独立容器和命名卷，Team Computer 按 Space 共享，Private Computer 绑定到同一 Space 中的单个 Bot。容器由控制面登记专用 Runner 和令牌，Runner 握手的 `kind` 只声明类型，由认证后的数据库记录校验。项目准备走 Provider 的独立接口，Agent 执行仍走原有 `run.start` 协议、仓库校验与审批链路。
- 浏览器由容器内的受控进程独占。人工端通过控制面鉴权访问画面和输入，Agent 经容器工具观察和操作。浏览器进程串行处理写入与接管租约，租约交还或超时后要求 Agent 重新观测页面。受控工具发现登录、CAPTCHA、Passkey 或支付步骤时向控制面请求 `human_takeover` 帮助，由对话卡片及移动端推送引导工作区所有者接管。

- Fly Machines 适配器使用专用 App 内按 Computer 标识管理的微虚拟机和加密持久化卷。云端实例不注册公开服务。控制面只调用内置的配置、项目准备、浏览器和计费租约操作。敏感输入与返回通过应用层加密传输，Runner 凭证留在受保护的 guest 凭证目录，不进入云实例配置、参数和日志。
- 云实例启动前先提交 Credits 预扣。Guest 在短时计费租约到期后自行关闭，即使控制面不可达。续期需要再次校验配额与余额。状态和 Runner 协议沿用既有流程。

### 托管计费与 Credits

- 自托管未配置托管能力和计费时，现有 Runner、模型和上传流程保持可用。BYOK 模型调用仅统计用量，托管模型与云 Sandbox 按 Workspace 计费。
- 月度赠送绑定订阅账期，到期失效。Stripe 续订付款成功后按账期幂等发放。充值永久保留，降级后仍可使用。
- Credits 原子预扣与结算按 FEFO 使用当期月赠、限时赠送和永久充值额度。限时赠送内部按到期时间排序。预扣释放退回原额度桶，过期额度保持失效。退款按原充值流水核减。已消费的退款部分在原额度桶记录应扣差额，并计入工作区可用额度，其他额度桶的来源和到期日保持原值。

- `billing_plans` 与 `subscriptions` 管理工作区配额及 Stripe 订阅。`credit_buckets` 保存额度来源和可用余额，`credit_reservations` 保留原扣款分配，`credit_ledger` 追加记录余额变更。所有计费写入按工作区事务锁串行化。`model_pricing` 记录生效时间与分项价格，计量明细进入 `usage_ledger`。金额以整数微美分保存。
- Stripe Webhook 使用 `POST /api/stripe/webhook` 的原始请求体验签，事件 ID 与业务来源双重去重。Checkout 与 Customer Portal 仅允许空间所有者操作，重定向使用控制面配置的 Web Origin。

### 用量与运维

- `usage.summary` 与 `GET /api/workspaces/:workspaceId/usage.csv` 使用现有 Workspace 成员鉴权。成员可查自身用量，所有者和 Maintainer 可查工作区聚合。对账按 UTC 日、周、月汇总。账号、工作区与 Credits 阈值通知通过站内通知唯一键按账期去重，并沿用 Expo Push。
- Web `/ops` 与控制面运维 API 只授权经验证且邮箱命中 `KIPIVO_OPS_ADMIN_EMAILS` 的正式会话。运维查询使用元数据与聚合字段白名单。全部运维写入在同一事务追加带原因的 `ops_audit_logs` 审计记录。审计拒绝应用侧修改和删除。
- 新注册的本机 Runner 在 `runners.registered_by_user_id` 记录注册人，账号删除时外键置空。账号冻结事务销毁正式会话，保存短时会话摘要用于拒绝冻结凭证，并标记 Runner Token 已吊销。冻结凭证访问 RPC 或 Runner WebSocket 返回 `403`。提交后通过 Redis 断开受影响的在线 Runner。
- 冻结时隔离个人空间中的全部 Runner、跨空间由该用户登记的本机 Runner，以及其拥有 `owner` 或 `maintainer` 权限的团队空间内归属未知的旧本机 Runner。仅为 `member` 的团队空间不因此隔离旧设备。团队共享 Sandbox 不受该账号冻结连带销毁。审计记录包含受影响的 `runnerIds`。解冻后重新认证，已吊销的 Runner Token 需由未冻结的 `owner` 或 `maintainer` 重新登记。
- API 和 Web 的结构化请求日志使用 evlog，日志按固定字段构造。配置 PostHog、OTLP 或 SLO Webhook 后，才向相应服务发送有界脱敏事件。客户端诊断由用户显式打开，走控制面诊断端点，不上传原始错误消息、绝对路径或工作区内容。

### 模型凭证与硬预算

模型凭证由账号拥有，控制面使用 `KIPIVO_CREDENTIALS_SECRET`（部署兼容值为 `BETTER_AUTH_SECRET`）以 AES-256-GCM 加密，按账号与凭证 ID 绑定。自定义模型地址走 MCP 共享的出站网络校验。工作区字段可覆盖账号默认模型、思考深度和审批模式。账号与工作区费用上限同时生效。

`scripts/rotate-encryption-key.ts` 使用 `OLD_KIPIVO_CREDENTIALS_SECRET` 与 `NEW_KIPIVO_CREDENTIALS_SECRET` 在一个事务中轮换模型、MCP 与 Webhook 密文。MCP 读取兼容曾使用 `BETTER_AUTH_SECRET` 写入的旧密文。轮换前暂停控制面写入，完成后更新控制面主密钥并重启。

### 搜索、收件箱与工作区偏好

- 搜索先校验 Workspace 所有权，再按数据自身的 Workspace 归属过滤。PostgreSQL 使用 `pg_trgm` 与 `simple` tsvector 的 GIN 索引。响应只含有界纯文本片段和控制面生成的站内目标。
- 通知按用户和 Workspace 保存，唯一事件键防止重复。站内通知落库后通过 Workspace SSE 失效。免打扰按用户选择的 IANA 时区计算，常规推送静默，待审批等紧急通知继续发送。
- Prompt Snippets 支持个人与工作区作用域。项目可以配置默认模型和审批模式，审批仍执行 Workspace 硬阻止规则。Bot 置顶和稍后处理由所有者管理。日程复用 `mode` 和 `ends_at`，静默模式保留巡检报告，明确无变化才抑制提示。

BYOK 预设覆盖 OpenAI、OpenRouter、Anthropic 原生及兼容端点、DeepSeek 与自托管 OpenAI-compatible／Ollama 网关。自定义端点须提供有效凭证并满足既有 HTTPS、DNS 和公开地址校验。控制面拒绝私网和回环地址，本期不提供 Runner 推理代理。

每次 Cloud Bot 模型请求前，控制面持有账号事务锁，按模型上下文和输出上限预留估算费用。收到模型用量后，输入（含缓存 token）与输出 token 按配置的每百万 token 美分费率结算，成功但缺少用量回报时按预留金额结算，失败且无有效用量时释放预留。全局维护周期回收超过 15 分钟仍未结算的孤儿预留。日和月按 UTC 计算。配置预算时缺少费率会拒绝推理。单轮连续工具调用和相同参数的重复调用各有独立上限，费用与循环熔断在所有审批模式下生效。

### 自托管与桌面分发

生产部署由 Caddy 提供同源 HTTPS。Web 使用 Nitro 的 Bun preset 打包 TanStack Start SSR 和静态资源，直接从 `.output` 启动。控制面使用原生 `Bun.serve` 承载 API、SSE 和 Runner WebSocket，并通过独立迁移服务管理数据库。数据库、Redis 和附件目录保留在私有容器网络与持久卷内。公网 `/healthz` 检查控制面的网络依赖，`/readyz` 额外检查当前运行所需的业务表结构。Railway 网关用独立的 `/gateway-healthz` 探活，Web 服务在私网通过自身的 `/healthz` 探活。请求与关键安全操作以 JSON 输出，按请求、工作区和 Run 的 ID 关联。

Desktop 发布工作流将安装包上传到公开分发仓库的草稿 Release。客户端只接受 HTTPS 更新并用编译时公钥验证软件包。Windows 客户端连接远程 Runner，内嵌 Runner 保留 Unix 的文件权限和进程组隔离。三端本机控制面配置和部署步骤见 `infra/selfhost/README.md`。

### 移动端分发

Mobile 使用 `expo-updates` 从 EAS Update 获取与平台、构建渠道和原生指纹匹配的 JS 与资源更新。原生依赖、构建配置、iOS 审批委托源码或构建时的控制面 origin 变更后，需要发布匹配的新安装包。App 冷启动时在后台检查更新，离线时可从缓存或内置 bundle 启动。渠道和发布步骤见 [移动端 README](apps/mobile/README.md#ota-更新)。

### 外部 Skill 导入

`skills.import` 先校验工作区归属，再通过 `integrationFetch` 读取单个 HTTPS `SKILL.md`。GitHub 简写使用 `raw.githubusercontent.com` 的 `HEAD` 指向默认分支。网络层校验解析结果和 TLS 主机名、拒绝重定向并在流式下载时限制 64 KiB。只保存名称、可选简介和 Markdown 正文，默认仅在当前工作区可见。导入不会跟随文档链接、下载附属文件或安装脚本与 hooks。Skill 正文沿用工作区参考上下文和既有工具审批策略。

### 公网认证与账号数据

控制面使用 Redis 原子计数限制认证写入、上传与业务写入。实例共用同一数据库的限流桶。默认以直连地址限流，受信反向代理可通过部署配置转交客户端地址。会话与验证码以 PostgreSQL 为准，账号会话超额时保留最近建立的会话。账号删除事务清理其工作区图和认证数据，同时登记待删附件键，提交后断开 Runner 并清理存储。现有低频存储维护重试未完成的对象删除。可选邮件适配器只负责发出 Better Auth 的重置邮件。
