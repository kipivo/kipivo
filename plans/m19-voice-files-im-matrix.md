# M19：Mobile 语音派活、独立文件库 (`/files`) 与多 IM 渠道矩阵

> 前置条件：M18 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **范围与安全红线**：
>
> - IM 渠道适配器全部内聚在 `apps/api/src/channels/`，复用既有 `ChannelAdapter` 接口与统一 `messages` 流，不拆新包。
> - 群聊中外部成员可与 Bot 对话，但审批卡片与高危操作仅允许具备权限的 Workspace 成员点击生效。
> - 语音上传文件大小硬上限（如 `10MB`）、时长上限（如 `120s`），转写完成后立即清理临时音频。

## 1. 目标

补齐移动外出语音派活、集中化文件/产物浏览中心，以及面向团队日常协作的主流 IM 渠道矩阵。

## 2. 交付清单（施工级明细）

### 2.1 Mobile 语音派活（`apps/mobile` + `apps/api` + `packages/protocol`）

- **后端转写接口（`apps/api/src/agent/transcription.ts`）**：
  - 定义 provider-neutral 的 `TranscriptionAdapter` 接口（默认提供 OpenAI-compatible `/audio/transcriptions` 适配器，读取环境变量或用户 BYOK 凭证，未配置时前端隐藏语音按钮）；
  - 新增 `POST /api/transcribe`（需用户鉴权、受 M16 限流保护、校验音频 MIME 如 `audio/m4a` / `audio/webm` / `audio/mpeg` 与 `10MB` 上限），返回 `{ text: string, durationMs?: number }`。
- **Mobile 录音交互（优先保证 Android）**：
  - 使用 Expo 官方音频录音 API，在 Bot 对话框与派活表单增加按住录音 / 停止发送按钮（含麦克风权限提示、录音计时与取消滑动）；
  - 转写成功后回填到输入框供用户快速确认修改或一键发送，不直接跳过预览盲发。

### 2.2 独立文件与产物库（`packages/protocol` + `apps/api` + `packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- **oRPC 接口**：
  - `files.list({ workspaceId, kind?: 'attachment' | 'artifact_blob', cursor?, limit? })`
  - `files.delete({ workspaceId, fileId })`（校验归属，先删对象存储再删 DB 记录，清空关联引用）。
- **前端路由与视图**：
  - Web & Desktop 新增 `/(workbench)/workspaces/$workspaceId/files.tsx`（两端路由一一对应），支持按类型筛选、图片缩略图预览、大小/SHA256 展示、下载与删除；
  - Mobile 同步在 Workspace 入口提供文件列表查看与预览。

### 2.3 多 IM 渠道矩阵（`apps/api/src/channels/` + `packages/blocks`）

- 扩展 `channel_bindings.platform` 枚举：`'telegram' | 'slack' | 'discord' | 'feishu'`。
- 在 `apps/api/src/channels/` 下按统一 `ChannelAdapter` 实现 3 个新适配器：
  - `slack.ts`：Slack Events API + `X-Slack-Signature`（HMAC-SHA256 + 5 分钟时间戳防重放）+ Block Kit 交互审批按钮；
  - `discord.ts`：Discord Interactions Endpoint + Ed25519 签名校验 + Component 按钮审批；
  - `feishu.ts`：飞书事件订阅（Challenge + 签名/Token 校验）+ 交互卡片审批回调。
- 统一在 `apps/api/src/control-plane/http.ts` 挂载 `/channels/:platform/webhook`（与既有 Caddy `/channels/*` 规则自动对齐）。
- Web / Desktop 的 Bot 设置页新增对应 IM 渠道绑定/解绑配置面板，同步补齐 `@kipivo/i18n` 中英文词条。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 语音转写端点（mock HTTP）、超大音频与非法 MIME 拦截、未配置转写服务返回明确错误；
   - `files.list` 分页/跨空间隔离与 `files.delete` 先删对象再删库；
   - Slack / Discord / 飞书验签通过与篡改返回 `401`、消息入流、审批按钮回调权限校验与幂等。
2. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 及 Android Metro 导出通过。
3. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
