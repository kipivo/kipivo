# 阶段三：线上实测、真机验收、体验加固与公开 Beta 发布计划（R1 – R4）

> 前置条件：M0–M14、统一邮箱密码 + 三端 Web PKCE 登录（`13f5cfe`）均已合入 `main`，Railway 生产环境 5 服务已上线并通过 `/healthz` 与 `/readyz`。
> 原则：**暂停新增大功能**，把重心从“功能建设”切换为“真实可用、真机验证、性能/安全加固与 3 分钟上手分发”。

---

## R1：线上实测与本机电脑真实 Agent 联动

**目标**：在不依赖 Mock 的真实生产控制面与真实本机订阅 Agent 上，跑通端到端 Proof-of-Work 与 Bot 双模式闭环。

### 执行清单

1. **生产实例初始化与封口**
   - 打开线上公网入口，使用邮箱 + 密码（≥12 位）注册主账号，确认个人 Workspace 自动创建。
   - 注册完成后在 Railway `api` 服务配置 `KIPIVO_ALLOW_SIGNUP=0`（或配置 `KIPIVO_ALLOWED_EMAILS` 白名单），防止陌生人注册占用实例。
   - 按需补齐 GitHub OAuth 密钥，验证邮箱密码与 GitHub 两种登录方式共存。
2. **本机 `kipivod` 与 Desktop 联动**
   - 在本机终端执行 `kipivo login --api <public-origin>` 完成 Device Flow，进入测试 Git 仓库执行 `kipivo link` 并启动 `kipivo daemon`。
   - 启动 Tauri Desktop，在未登录页配置同一公网控制面 URL，完成 Web PKCE Deep Link（`kipivo://auth/callback`）登录，验证自动复用已有 `kipivod`、系统托盘状态与全局快捷键。
3. **真实 Coding Agent 闭环验收（至少跑通 3 个真实任务）**
   - 新建 `runner_executor` 模式 Bot，绑定本机 Runner 与测试仓库，派发真实需求（包含至少 1 次图片/文件附件上传）。
   - 验证：流式事件时间线实时滚动 → `.kipivo.toml` 检查结果 → Diff 文件树与语法高亮 → 带反馈打回生成子 Run → 脏工作区/非默认分支保护提示 → 一键 `squash` 合并入 `default_branch` 且 Worktree 自动清理。
   - 如配置了 BYOK 模型密钥，同步验证 `cloud_pi` 模式下的持续对话、MCP 工具审批（`ask`）与日/月费用熔断。
4. **多语言与窄屏/键盘体检**
   - 验证公开页 `/en` 与 `/zh` 的 `<html lang>` 与 SEO 元数据；工作台无刷新切换中英文与明暗主题；1280px / 1024px / 390px 窄屏与 `Cmd+K` / `Escape` 焦点归还。

### 验收标准

- 真实 Agent 3 个任务全部完成「派活 → 审核 → 合并」闭环；记录所有真实体验毛刺并逐项修复、补齐回归测试。

---

## R2：Mobile 真机 Dev Build 全链路验收与 1 周 Dogfooding

**目标**：跑通核心场景——在外出 5G 环境下用手机远程调度电脑上的本机订阅 AI 干活，并通过推送一键审批合并。

### 执行清单

1. **构建并安装真机 Build（优先保证 Android）**（按 [apps/mobile/README.md](../apps/mobile/README.md)）
   - 在 `apps/mobile` 设置 `EXPO_PUBLIC_API_URL=<public-origin>`。
   - 执行 `npx eas-cli init`，优先配置 Android Firebase FCM v1（`google-services.json`）并打出 `development` 或独立 `preview` APK 安装到安卓真机；iOS 真机与 APNs 后续跟进。
2. **真机 6 项必过验收**
   - **统一 Web PKCE 登录与登出**：点击登录跳系统浏览器用邮箱密码登录 → 自动回跳 `kipivo-mobile://auth/callback` 进首页；登出后会话撤销且本地 SecureStore 与推送 token 清理干净。
   - **移动端新建 Bot 与附件派活**：手机新建 Bot（一步选默认项目、执行器与首选本机 Runner），通过相册/拍照/文件选择器上传附件发起任务。
   - **首选 Runner 离线排队领单**：关闭电脑 `kipivod` → 手机派活进入 `queued` → 重新上线电脑，验证自动领单执行。
   - **三态推送直达**：在前台、后台、完全杀掉冷启动三种状态下，分别点按 Run 完成/失败推送与 Bot 审批推送，确认直达对应 Run 详情页或审批卡片。
   - **审批与合并闭环**：在手机查看摘要、检查结果、文件 Diff；验证截断 Diff 二次确认、一键批准合并与带反馈打回。
   - **预算与审批模式**：在手机查看用量/预算状态、切换默认审批模式并接收预算告警通知。
3. **1 周真实日常 Dogfooding**
   - 连续 7 天用 Kipivo（Web + Desktop + Mobile）处理真实日常开发任务，重点收集弱网恢复、Mac 休眠唤醒后重连、长耗时 Agent 兼容性与交互卡点，集中修复。

### 验收标准

- 真机 6 项验收清单全部通过；1 周 Dogfooding 收集的 P0/P1 体验问题全部清零且 `bun run check` 全绿。

---

## R3：极限性能压测与发布前安全复核

**目标**：在对外公开分发前消除大负载卡顿、弱网异常与潜在安全盲区。

### 执行清单

1. **前端性能体检**
   - 构造 5,000+ 行大 Diff、500+ 条高频流式事件、长 Bot 对话流，实测 Web / Desktop / Mobile 的渲染帧率与内存占用，消除滚动掉帧与切换卡顿。
2. **故障注入与幂等验证**
   - 模拟 WS 频繁闪断、Redis 重启、上游模型 429/500 超时、并发重复点击批准/拒绝，验证事件 spool 续传零丢失、预算预扣零泄漏、状态转移零死锁。
3. **发布前安全复核**
   - 复核 BYOK 与集成密钥脱敏（API 零明文回传）、MCP SSRF 防护、文件下载安全头（`nosniff` / `Content-Disposition` / `CSP: sandbox`）、`run.start` 零可执行字段、过期文件回收与 `category=security_audit` 审计日志。

### 验收标准

- 大负载压测无明显卡顿；故障注入后系统自动恢复且无脏状态；安全复核清单全项通过。

---

## R4：打包分发与公开 Beta 发布

**目标**：让外部开发者能在 3 分钟内安装并跑通第一个任务，收集首批 20–50 位真实用户反馈（再据此排期 V2 团队协作 / 云托管计费 / 更多 IM 渠道）。

### 执行清单

1. **Desktop 签名发布流水线**（按 [infra/selfhost/README.md](../infra/selfhost/README.md)）
   - 创建公开分发仓库，在 GitHub Actions 配置 `KIPIVO_RELEASE_REPOSITORY`、`KIPIVO_UPDATE_PUBKEY`、`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 与 `KIPIVO_RELEASE_TOKEN`。
   - 打 `desktop-v0.1.0` tag，验证 macOS DMG、Windows NSIS、Linux DEB/AppImage 产物与签名自动更新清单正常生成并可升级。
2. **CLI 便捷安装**
   - 发布 `kipivo` 预编译二进制至 GitHub Releases，提供 `install.sh` / Homebrew 安装命令，方便无桌面环境机器快速部署 `kipivod`。
3. **Mobile 内测分发**
   - 发布 iOS TestFlight 与 Android Internal Testing 构建。
4. **公开文档与 60 秒演示**
   - 精简根 `README.md` 为 3 分钟快速开始指南；录制 60 秒真机演示（手机派活 → 电脑本机 AI 干活 → 手机看 Diff 一键合并），开放 GitHub Discussions / Issues 收集首批反馈。

### 验收标准

- 陌生机器按 README 在 3 分钟内完成安装并跑通首个任务；Desktop 自动更新验证通过；Mobile TestFlight / Internal Testing 可正常安装使用。
