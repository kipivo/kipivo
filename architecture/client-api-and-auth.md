# 客户端通信与身份认证

[架构总览](../ARCHITECTURE.md)

## 通信链路

### 客户端与控制面的业务读写

业务读写统一经 oRPC `/rpc`。事件通过 `listEvents({ runId, afterSeq })` 按游标增量读取。

语音转写通过 `GET /api/transcribe` 暴露当前会话和 Workspace 的能力，`POST /api/transcribe` 用同一会话鉴权与现有上传限流。临时音频受 10 MiB 上限和 MIME 白名单保护。控制面用 FFmpeg 在无网络协议的本机子进程解码有界 PCM 样本，验证实际音频时长不超过 120 秒，然后通过既有 HTTPS 出站校验发送给配置的 OpenAI-compatible 转写适配器。可使用 `KIPIVO_TRANSCRIPTION_API_KEY`、`KIPIVO_TRANSCRIPTION_URL`、`KIPIVO_TRANSCRIPTION_MODEL` 或有效的 Workspace BYOK 配置。结束即清理临时音频。Mobile 在能力关闭时隐藏录音入口，转写内容先回填草稿，由用户确认派发。

### 控制面向客户端发送实时失效信号

控制面在数据库事务提交后通过 Redis Pub/Sub 广播 `workspace:<id>` 或 `run:<id>` 的无内容失效信号。高频 run 信号合并到 250 ms 窗口，终态变更立即发出。SSE 和 `/rpc` 共用 Cookie 或 bearer 鉴权，服务端逐个校验 topic 权限。

`client` 使用宿主注入的 `fetch` 读取 SSE 流。收到 run 信号后按游标追加事件，其余信号使对应查询失效。重连或回到前台时刷新活跃查询。

## 身份认证与本机凭证

### 浏览器登录

Web 的浏览器认证页面集中在无路径前缀的 `src/routes/(auth)/` 路由组，共用认证布局。入口为 `/sign-in`、`/sign-up`、`/forgot-password`、`/reset-password`、`/two-factor`、`/desktop-sign-in`、`/mobile-sign-in` 和 `/oauth/consent`。登录、注册和第二因素验证保留已校验的 `returnTo`、`invite` 和 `backup` 参数，认证后继续原流程。认证页面使用 `Cache-Control: no-store` 和 `Referrer-Policy: no-referrer`。密码重置邮件继续链接到 `/reset-password`。注册与邮件策略由控制面决定。

- Web 使用 Better Auth 邮箱密码和 Cookie session，配置 GitHub OAuth 后也可用 GitHub 登录。邮箱密码至少 12 个字符。`KIPIVO_ALLOW_SIGNUP=0` 或 `false` 关闭邮箱注册，`KIPIVO_ALLOWED_EMAILS` 可配置不区分大小写的邮箱注册白名单。已有账号可继续登录。Dev Login 仅限于非生产环境。`GET /api/auth/providers` 供登录页读取可用入口。
- M21B 为已启用 2FA 的账号区分登录方式。邮箱密码或 GitHub OAuth 完成身份验证后，只进入短时第二因素挑战。验证 Kipivo TOTP 或原子消费一枚恢复码后，服务端才签发正式会话。Desktop / Mobile PKCE 授权和 CLI Device Flow 确认都要求正式会话。Passkey 登录要求 `userVerification: "required"`，服务端验证 WebAuthn 签名及 UV 标志。通过验证后直接签发正式会话。
- 已启用 2FA 的账号关闭 2FA 或执行 `account.delete` 时，须验证当前密码和 TOTP 或一次性恢复码，或者完成新的 Passkey UV 验证。Passkey 重验证凭证绑定当前账号、会话与具体操作，短时有效且只可消费一次。恢复码加密存储并一次性消费。

### Desktop 与 Mobile 授权

- Desktop 和 Mobile 各自生成 `code_verifier`、`code_challenge` 和 `state`，在系统浏览器打开同源的 `/desktop-sign-in` 或 `/mobile-sign-in`。用户登录后确认授权。API 在 Better Auth 现有 `verification` 表存储绑定客户端类型与 challenge 的 code 哈希，有效期 60 秒。回跳地址分别为 `kipivo://auth/callback` 和 `kipivo-mobile://auth/callback`，仅传一次性 `code` 与 `state`。客户端校验 `state` 后将 code 与 verifier 提交到各自的 `/api/desktop/exchange` 或 `/api/mobile/exchange`。API 原子兑换一次性 code，Desktop 将返回的 Bearer session 存入系统钥匙串，Mobile 存入按控制面 origin 隔离的 `expo-secure-store`。

Desktop 登录页允许配置自托管控制面 origin。保存后重启应用以重新加载该 origin 的 HTTP 权限范围，钥匙串及本机 Runner 凭证按 origin 校验。

### CLI 授权与本机配置

- CLI 使用 `kipivo login` 发起 Device Flow。用户在浏览器确认后，API 注册 runner 并签发 `runner_token`，供守护进程及 `kipivo link` 使用。Desktop 也可通过 `runners.register` 给自己托管的守护进程签发凭证。
- `kipivo auth login` 使用独立的 Device Flow 客户端。已登录的浏览器确认请求用途后，`/api/auth/device/token` 签发正常的 Better Auth 用户会话。用户凭证只存于权限为 `0600` 的 `user-session.json`，从账号安全会话列表或 `kipivo auth logout` 撤销。Runner 凭证继续使用 `credentials`。两类设备授权码限定各自的兑换端点，两类凭证分别用于用户 RPC/SSE 和 Runner 专有端点。日志与诊断不记录明文凭证，执行器环境白名单排除用户会话凭证。
- 终端复用 `workspaces`、`tasks`、`runs`、`listEvents`、`approvals`、`bots` 和 `messages` 的用户 RPC。终端沿用工作空间权限、审核 SHA、截断确认和结构化审批规则。运行跟踪通过 SSE 失效通知与 RPC 游标读取事件，连接异常时定期查询。CLI 工作空间选择由参数、环境变量、当前仓库绑定和本地默认设置依序解析。
- Runner 令牌可通过 `POST /api/runner/logout` 自行吊销。`binding.unlink` 仅删除当前 Runner 的项目绑定，并在有未完成的派发或执行时拒绝删除。CLI 修改时使用本机锁保护凭证、绑定和 worktree，支持明确的离线解绑。Runner 仍从本机绑定解析目录并核对 remote。
- 本地 CLI 支持目录扫描和预览、自检配置生成与显式本地试跑、shell 补全，以及 launchd 和 systemd 用户服务。Worktree 清理由本机实例锁、持久化 run 状态和 Git worktree 管理保护，保留活跃执行和待审工作树。

## 公网认证与账号数据

控制面使用 Redis 原子计数限制认证写入、上传与业务写入。实例共用同一数据库的限流桶。默认以直连地址限流，受信反向代理可通过部署配置转交客户端地址。会话与验证码以 PostgreSQL 为准，账号会话超额时保留最近建立的会话。账号删除事务清理其工作区图和认证数据，同时登记待删附件键，提交后断开 Runner 并清理存储。现有低频存储维护重试未完成的对象删除。可选邮件适配器只负责发出 Better Auth 的重置邮件。
