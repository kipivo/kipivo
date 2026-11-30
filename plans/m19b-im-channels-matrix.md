# M19B：多 IM 渠道架构重构与 Slack / Discord / 飞书接入

> **执行顺序**：Wave 3 · 第 3 个（紧接 M19A 之后）。
> **前置条件**：M19A 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md) 与 `apps/api/src/channels/index.ts`。
>
> **安全与范围红线**：
>
> - IM 渠道适配器全部内聚在 `apps/api/src/channels/`，不拆新包；复用统一 `messages`、`approvals` 与 `channel_outbox` 投递机制。
> - 所有渠道验签必须严格遵循各平台官方签名规范并使用恒定时间比较，验签失败一律返回 `401`。
> - 群聊/频道中外部成员可向 Bot 提问或发消息，但审批卡片按钮与高危合并操作**仅允许已绑定的授权操作人（Space 所有者 / 后续 M21A 具备审批权限的成员）点击生效**，其他点击一律拒绝并回显无权提示。
> - 保持 Telegram 原有身份校验。Slack、Discord 和飞书只对群聊中的显式 Bot 提及或提问命令开放外部成员入口。对 `cloud_pi` 只使用本次问题，禁止加载主会话历史、Memory、Skill 或工具，答案只回原频道。对 `runner_executor` 将问题标记为不可信并转交 Workspace 所有者，由所有者手动派活。回执只回原频道。截断 Diff 一律在 Kipivo 完整详情中批准。
> - 所有新 IM 渠道按环境变量按需启用；未配置对应密钥时自动禁用，零隐式外部依赖。

## 1. 目标

先将当前硬编码为 Telegram 单例的 `apps/api/src/channels/` 重构为真正的多平台 `ChannelAdapter` 注册表，再按统一协议接入 Slack、Discord 与飞书三个主流团队 IM 渠道。

## 2. 交付清单（施工级明细）

### 2.1 Schema 与渠道网关注册表重构（`packages/protocol` + `apps/api/src/channels/`）

- **Schema 对齐（`packages/protocol/src/bot-settings.ts` + `apps/api/src/db/schema/channels.ts` + `db:generate`）**：
  - 扩展现有枚举 `channel_provider`（列名为 `channel_bindings.provider`，注意不是 `platform`）：由 `['telegram']` 扩展为 `['telegram', 'slack', 'discord', 'feishu']`；
  - `channel_link_challenges` 增加 `provider` 列（默认 `'telegram'` 保持向后兼容），使临时绑定码与目标平台绑定；
  - `channels.createLink` 扩展可选 `provider` 参数（默认 `'telegram'`），`channels.providers`（或 `list` 附带）返回当前实例已启用的 IM 平台列表。
- **抽离平台无关接口（`apps/api/src/channels/adapter.ts`）**：
  - 将目前定义在 `telegram.ts` 中的 `ChannelAdapter`、`ChannelMessage`、`ChannelCallback` 提升至独立接口文件；
  - 重构 `apps/api/src/channels/index.ts` 的 `createChannelGateway`：接收按 `provider` 索引的适配器映射 `Record<ChannelProvider, ChannelAdapter | undefined>`；
  - 重构 `apps/api/src/channels/outbox.ts`：按 `channel_bindings.provider` 分发到对应适配器发送消息/审批卡，互不干扰。
  - 在 `apps/api/src/control-plane/http.ts` 统一挂载 `POST /channels/:provider/webhook`（保留 `/channels/telegram/webhook` 完全兼容，且自动匹配既有 Caddy `/channels/*` 规则）。

### 2.2 三个新平台适配器（`apps/api/src/channels/`）

- **`slack.ts`（Slack Events API + Interactivity）**：
  - 校验 `X-Slack-Signature`（HMAC-SHA256）+ `X-Slack-Request-Timestamp`（5 分钟窗口防重放）；
  - 处理 `url_verification` challenge、频道/私信消息与 `/kipivo_link <code>` 绑定；
  - 使用 Block Kit 渲染审批卡片与 Approve / Reject 按钮回调。
- **`discord.ts`（Discord Interactions Endpoint）**：
  - 使用 Web Crypto / Node `crypto` 校验 Ed25519 签名（`X-Signature-Ed25519` + `X-Signature-Timestamp`）；
  - 处理 `PING`（Type 1）握手、Slash 命令/消息派发与 Message Component 按钮审批回调。
- **`feishu.ts`（飞书事件订阅 + 交互卡片回调）**：
  - 校验飞书 Challenge、签名/Verification Token；
  - 处理消息事件绑定与派发，以及交互式卡片按钮审批回调。

平台配置统一把各自的事件、命令和交互回调发送到 `/channels/<provider>/webhook`。Slack 配置 `/kipivo_link`、`/kipivo_ask`、`app_mention` 和 Bot 可见的消息事件。Discord 注册 `/kipivo_link` 的必填字符串选项 `code`，以及 `/kipivo_ask` 的必填字符串选项 `question`。飞书自建应用订阅 `im.message.receive_v1` 和新版 `card.action.trigger`，启用 Encrypt Key 并在频道发送 `/kipivo_link <code>`，外部提问可使用 `/kipivo_ask <问题>`。

### 2.3 管理界面与多语言（`packages/blocks` + `packages/i18n`）

- Web / Desktop 的 Bot 设置页（渠道配置面板）支持按已启用平台选择并展示 Telegram / Slack / Discord / 飞书绑定码、已绑定频道列表与解绑操作；
- 同步补齐 `packages/i18n/messages/en.json` 与 `zh.json` 词条。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 既有 Telegram 绑定、派发与审批回归测试全绿；
   - Slack（合法签名 / 篡改 / 过期时间戳 `401`）、Discord（Ed25519 合法 / 篡改 `401` + `PING`）、飞书（Challenge / 签名校验 `401`）；
   - 三平台重复 `update_id` 幂等、绑定码兑换、非绑定授权人点击审批按钮被拒、截断 Diff 审批拒绝直接点按并引导回 Kipivo 确认；
   - `channel_outbox` 多平台混合投递互不阻塞。
   - 外部群成员只有显式提问才触发。验证 Cloud 问答的上下文与工具隔离、回复仅回原频道，以及 Runner 型 Bot 仅转交且不派活。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
