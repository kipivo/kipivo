# M19：Mobile 语音派活、独立文件库 (`/files`) 与多 IM 渠道矩阵

> 前置条件：M18 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围红线**：
>
> - IM 渠道适配器全部内聚在 `apps/api/src/channels/`，复用既有 `ChannelAdapter` 接口与统一 `messages` 流。
> - 群聊中外部成员可与 Bot 对话，但审批卡片与高危操作仅允许具备权限的 Workspace 成员点击生效。

## 1. 目标

补齐移动外出语音派活、集中化文件/产物浏览中心以及面向团队日常协作的主流 IM 渠道矩阵。

## 2. 交付清单

### 2.1 Mobile 语音派活（`apps/mobile` + `apps/api`）

- 在 `apps/api` 增加 provider-neutral 的 `TranscriptionAdapter` 接口（对接兼容 OpenAI Audio / Whisper 的语音转写端点，复用 BYOK 或环境变量配置）。
- 在 `apps/mobile`（优先保证 Android）对话与派活输入框增加按住录音按钮：上传音频 → 转写回填文本（支持编辑确认或直接发送给 Bot / 本机 Runner）。

### 2.2 独立文件与产物库（`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- 在工作台新增 `/workspaces/$workspaceId/files` 页面（Mobile 同步提供入口）：
  - 按时间、类型（`attachment` / `artifact_blob`）与关联 Bot/Run 筛选浏览文件；
  - 支持图片缩略图预览、大文本/报告下载与手工删除释放空间。

### 2.3 多 IM 渠道矩阵（`apps/api/src/channels/` + `packages/blocks`）

- 在现有 Telegram 适配器基础上，按统一 `ChannelAdapter` 接口扩展：
  - **Slack**（Events API + Block Kit 交互审批按钮 + 验签）；
  - **Discord**（Interactions Webhook + Ed25519 验签 + 按钮审批）；
  - **飞书 / Lark**（事件订阅验签 + 交互卡片回调）。
- 所有适配器统一复用 M11 文件附件同步与 M7 非阻塞审批校验逻辑。

## 3. 验收标准

1. `apps/api` 单测覆盖：语音转写端点（mock HTTP）、文件列表分页与删除、Slack/Discord/飞书验签、消息入流与审批按钮回调幂等。
2. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 及 Android Metro 导出通过。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
