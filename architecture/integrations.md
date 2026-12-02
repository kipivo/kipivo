# 外部集成

[架构总览](../ARCHITECTURE.md)

## Webhook 与外部 MCP 客户端

- `POST /webhooks/:triggerId` 按 `webhook_triggers.provider` 读取加密签名密钥，对原始请求体计算平台签名并使用恒定时间比较。无效签名统一返回 `401`。`webhook_deliveries` 用 `(trigger_id, delivery_id)` 唯一键拒绝重复投递。Generic 的签名输入是 UTF-8 投递 ID、一个点和原始请求体。GitHub 额外按原始请求体摘要去重，Sentry 使用该摘要作为投递 ID。密钥经 `KIPIVO_CREDENTIALS_SECRET` 加密，管理接口仅在创建和轮换时返回新密钥。
- Webhook 派发只采用明确标为不可信的事件输入和触发器模板，排除用户私有 Memory、设置与对话历史。`dispatch_source: webhook` 的 Run 仅派发给能验证执行器与检查均在隔离 Worktree 中运行的节点。`hello.capabilities.webhook_isolation` 按执行器声明该能力，`run.start.webhook_isolation` 标识需要隔离的任务。缺少能力的 Runner 不接收该指令，Runner 本机在启动前再次验证。合并与受控外部操作一律要求人工审批，默认 30 分钟后过期，仍保留 Workspace 的硬阻止规则。隔离执行器关闭工具网络、外部 MCP 和网页搜索，检查脚本采用同一隔离配置。Runner 探测隔离内的创建文件、隔离外的读写和本机网络，运行前复验。Webhook Run 不触发额外的云端预审。
- 外部 MCP 客户端以 Better Auth 官方 OAuth 2.1 Provider 走 Authorization Code + S256 PKCE。Web `/oauth/consent` 通过会话和 CSRF 校验显式确认客户端、Workspace 及 scopes。OAuth 数据表按官方插件 `1.7.28` 的七个模型迁移。客户端通过受限动态注册获取 client ID，访问令牌为 15 分钟有效的哈希存储不透明令牌。根目录 `/.well-known/oauth-authorization-server` 和 `/.well-known/oauth-protected-resource` 提供发现信息。
- `/mcp` 仅接受为该资源签发的 Bearer token，按授权 Workspace、有效所有权和 scope 校验每次调用。工具限定为 `list_projects`、`list_runs`、`get_run_diff` 和 `dispatch_task`。工具派发仅创建标准 Run，审批和合并保留在控制台。

## Issue 追踪器与 Prompt Links

- GitHub Issues、Linear 和 Jira 的入站事件沿用 M18 的验签、防重放和 Worktree 隔离要求。外部 Issue 与 Task 通过 `issue_links` 按项目、提供方和外部标识关联。回写走 `integrationFetch`，以 Run、状态和关联 Issue 幂等记录，并忽略自身回评事件。
- 外部回评默认关闭。Workspace `owner` 可按项目显式启用 `awaiting_review` 和 `completed` 回评，作为 M24 固定模板回写授权。维护者可以停用触发器，停用后仅 Workspace `owner` 可重新启用已配置回评的触发器。模板只含 Run 状态、检查结果摘要、Kipivo 链接与幂等标记。模型自由文本、Diff、私有上下文及凭证不进入模板。
- 按配置改状态或关单是人工合并确认的一部分，仅在 Run 已进入 `merged` 后执行。执行前核对外部状态与关联时保存的状态，检测到人工变更时挂起同步并保留远端状态。
- Desktop `kipivo://prompt` 和 Web `/dispatch` 生成的链接以项目 UUID 定位。手写 slug 须附 `workspace` UUID，按该空间内的 `projects.name` 派生 slug，仅接受唯一匹配。控制面按当前会话校验空间和项目归属，缺失、歧义或越权时拒绝。Web `/dispatch` 对可解析但超出应用长度限制的链接直接展示无效提示，并禁用缓存。Bun Web 与 Caddy 的传输上限为 320 KiB，使百分号编码后的链接有足够空间到达应用校验。Prompt Link 和 Mobile 系统分享仅预填草稿，实际派发必须由用户显式确认。
- Web 和 Desktop 复制 Prompt Link 时，按最终 URL 的 UTF-8 字节数及控制台跳转空间执行 8 KiB 预算，正文仍受 32,000 长度上限约束。超过 URL 预算时，只有用户主动复制才通过写限流的 `projects.createPromptLink` RPC 创建草稿快照，并生成 HTTPS `/dispatch?ref=...`。短链接失败时提示错误。
- `prompt_links` 仅保存高熵引用的 SHA-256 哈希与 AES-256-GCM 加密正文，并绑定 Workspace、项目和创建人。默认 7 天过期，使用现有凭证密钥轮换和低频维护清理，相关实体删除时级联清理。解析短链接时根据当前会话重新校验项目与 Workspace 成员资格，过期、不存在与越权统一返回不可访问。短链接正文不进入 URL、日志、遥测、运维视图或 Workspace 导出。
- Web `/dispatch` 和 `/console/dispatch` 禁止缓存并设置 `Referrer-Policy: no-referrer`。未登录时仅保留短链接引用，登录后解析并预填草稿。解析接口禁止缓存。链接打开、解析和预填均不创建 Task 或 Run。
- `webhooks.configureIssues` 仅接受 Workspace 所有者的会话请求。追踪器凭证沿用 Webhook 密钥加密及轮换，按触发器绑定。 `issue_outbox` 保存已提交 Run 状态的待回写记录，配置版本变化时跳过原记录。远端状态冲突或响应不明确时挂起回写，避免重复或覆盖人工操作。

## MCP 连接与 Skill 存储

MCP 服务器凭证经加密后保存到 API 数据库，并绑定账号和服务器 ID。注册信息可限定在指定工作区可见。控制面仅通过 HTTPS 连接配置的远端地址，禁用重定向，连接前校验 DNS 返回的所有地址并使用其中已校验的 IP 建连，同时以配置的主机名校验 TLS。GitHub 连接复用官方远端 MCP，凭证绑定当前工作区。Bot 启用某个服务器后才能发现和调用它，调用经过现有审批和精确的允许／阻止规则，外部工具输出始终作为不可信数据。Skill 可按账号范围或指定工作区保存，Bot 生成的 Skill 限于原工作区。

## 外部 Skill 导入

`skills.import` 先校验工作区归属，再通过 `integrationFetch` 读取单个 HTTPS `SKILL.md`。GitHub 简写使用 `raw.githubusercontent.com` 的 `HEAD` 指向默认分支。网络层校验解析结果和 TLS 主机名、拒绝重定向并在流式下载时限制 64 KiB。只保存名称、可选简介和 Markdown 正文，默认仅在当前工作区可见。导入不会跟随文档链接、下载附属文件或安装脚本与 hooks。Skill 正文沿用工作区参考上下文和既有工具审批策略。
