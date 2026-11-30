# M19A：Mobile 语音派活与独立文件库 (`/files`)

> **执行顺序**：Wave 3 · 第 2 个（紧接 M18 之后）。
> **前置条件**：M18 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
>
> **安全与边界红线**：
>
> - 语音上传文件大小硬上限 `10 MiB`、时长上限 `120s`，受 M16 Redis 限流保护；转写完成后立即清理临时音频，绝不持久化原录音。
> - `files.delete` 必须先删除底层对象存储文件成功后再删除数据库元数据（失败交由现有回收任务重试），并清空关联表引用。
> - Web 与 Desktop 的 `(console)` 路由文件保持一一对应（同步新增 `/console/workspaces/$workspaceId/files`）；`apps/mobile` 严禁引用 `@kipivo/ui` / `@kipivo/blocks`。

## 1. 目标

补齐移动外出单手语音派活能力，并落地全端集中化文件与产物库（`/files`），同时正式接通 M16B 在 Mobile「发现」页预留的文件库入口。

## 2. 交付清单（施工级明细）

### 2.1 Mobile 语音派活（`apps/api` + `packages/protocol` + `apps/mobile`）

- **后端转写适配器（`apps/api/src/agent/transcription.ts`）**：
  - 定义 provider-neutral 的 `TranscriptionAdapter` 接口（默认提供 OpenAI-compatible `/audio/transcriptions` 实现，按环境变量或用户已配置的 BYOK 凭证启用；**未配置时在能力接口返回 `transcriptionEnabled: false`，前端自动隐藏语音按钮**）；
  - 在 `apps/api/src/control-plane/http.ts` 挂载 `POST /api/transcribe`：
    - 要求有效用户会话鉴权并纳入 M16 上传限流桶；
    - 校验音频 MIME 白名单（`audio/m4a`、`audio/mp4`、`audio/webm`、`audio/mpeg`、`audio/wav`）与 `10 MiB` 硬上限；
    - 返回 `{ text: string, durationMs?: number }`，调用结束后立刻丢弃/清理临时缓冲。
- **Mobile 录音交互（优先保证 Android，兼容 iOS）**：
  - 使用 Expo 官方音频录音 API（`expo-audio` / 与当前 Expo SDK 兼容的稳定官方包），在 Bot 对话框（`apps/mobile/src/app/bots/[botId].tsx`）与派活表单（`apps/mobile/src/app/dispatch.tsx`）新增按住录音 / 停止发送按钮（含麦克风权限申请、录音计时器与滑动取消）；
  - 转写成功后**回填到输入框**供用户确认或微调后再发送，绝不跳过预览盲发。

### 2.2 独立文件与产物库（`packages/protocol` + `apps/api` + `packages/client` + `packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- **oRPC 契约与实现（`packages/protocol/src/rpc.ts` + `apps/api/src/storage/`）**：
  - `files.list({ workspaceId, kind?: 'attachment' | 'artifact_blob' | 'preview_asset', cursor?, limit? })` → 分页返回文件元数据（含 `id`, `filename`, `mimeType`, `sizeBytes`, `sha256`, `kind`, `runId`, `createdAt`, `expiresAt`），严格经 `ownedWorkspace` 校验归属；
  - `files.delete({ workspaceId, fileId })` → 校验归属，先删除对象存储（本地目录或 S3），成功后再删除 `files` 表记录并清理关联引用（如 `artifacts.fileId`、`tasks.fileIds` / `messages.fileIds` 中的孤立引用）。
- **前端路由与视图**：
  - Web（`apps/web/src/routes/(console)/console/workspaces/$workspaceId/files.tsx`）与 Desktop（`apps/desktop/src/routes/(console)/console/workspaces/$workspaceId/files.tsx`）一一对应，在左侧 Sidebar 挂载 `Files` 入口；
  - 业务视图落在 `packages/blocks/src/console/files.tsx`：支持按 `kind` 筛选、图片缩略图预览（经现有鉴权下载端点）、大小与 SHA-256 展示、下载与二次确认删除；
  - Mobile 在 `(tabs)/discover.tsx` 正式挂载「文件库」卡片入口与独立列表/预览页 `apps/mobile/src/app/files.tsx`。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - `POST /api/transcribe`（mock 上游 HTTP）、超过 `10 MiB` 与非法 MIME 返回 `400/413`、未配置转写服务返回明确错误；
   - `files.list` 按 `kind` 筛选、游标分页与跨 Workspace 越权拦截；
   - `files.delete` 先删对象再删库、对象删除失败时不误删元数据。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
3. `apps/mobile`：`bun --filter @kipivo/mobile typecheck`、`npx expo-doctor` 与 Android Metro 导出通过。
4. `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
