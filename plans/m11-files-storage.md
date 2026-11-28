# M11：文件附件、大产物对象存储与 Runner 安全拉取

> 前置条件：M7（Bot 持续对话）已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md) 与 [ARCHITECTURE.md](../ARCHITECTURE.md)。
> **安全红线**：
>
> - `files` 严格按 `workspace_id` 鉴权隔离，跨空间越权访问严禁通过。
> - `run.start` 严禁携带本机路径、下载凭证或环境变量，仅允许携带 `attachment_ids: id[]`；runner 必须使用既有 `runner_token` 向控制面受控端点流式拉取附件。
> - Runner 拉取的附件只能落在 `~/.kipivo/runs/<run_id>/attachments/`（位于用户 Git 仓库之外），强制清洗文件名防路径穿越并限制单文件与总大小，终态随 run 目录自动清理。
> - `StorageAdapter` 内聚在 `apps/api/src/storage/`，不拆微包。

## 1. 目标

补齐跨端（Web / Desktop / Mobile / IM）的文件上传、预览、下载与大产物对象存储能力，使 Bot 对话与任务派发支持截图、设计稿、日志、PDF 等附件输入，同时支持 Bot 产出非代码交付物（预览截图、报告、超大完整 Diff）。

## 2. 交付清单

### 2.1 存储抽象与数据模型（`packages/protocol` + `apps/api`）

- 新增 `files` 表（应用层 UUIDv7，Drizzle `db:generate` 生成迁移）：
  - `id, workspace_id, uploader_id, filename, mime_type, size_bytes, sha256, storage_key, kind ('attachment' | 'artifact_blob'), expires_at?, created_at`
- 新增关联字段：
  - `tasks` / `messages` 支持关联 `file_ids`（或 `message_attachments` 关联表）；
  - `artifacts` 增加可选 `file_id`（当 Diff 或非文本产物超出 DB 内联上限或为二进制图片/PDF 时，完整内容落对象存储，DB 仅存元数据与预览摘要）。
- 在 `apps/api/src/storage/` 实现 provider-neutral 的 `StorageAdapter` 接口：
  - **LocalFsAdapter**：本地开发与单机自托管默认使用本机受控目录（零外部依赖）；
  - **S3Adapter**：生产环境对接 S3 / Cloudflare R2 / MinIO（支持预签名 URL 或受控流式代理）。
- 鉴权上传 / 下载端点：
  - 校验 MIME 白名单与文件大小上限（如单文件 25MB，可配置）；
  - 下载响应强制设置 `Content-Disposition`、`X-Content-Type-Options: nosniff` 与 `Cache-Control: private, no-store`，防止上传 HTML/SVG 触发同源 XSS。

### 2.2 Runner 协议与安全附件拉取（`packages/protocol` + `crates/runner`）

- 扩展 Runner WS 协议（同步更新 `packages/protocol/fixtures/ws-messages.json` 及 TS/Rust 双向测试）：
  - `run.start` 增加可选 `attachment_ids?: id[]`（严格 UUIDv7 列表，上限如 16 个）；
  - `artifact` 支持回传已上传的大产物 `file_id`（供预览截图、报告与完整 Diff）。
- `crates/runner`：
  - 执行前通过 `runner_token` 流式下载 `attachment_ids` 到 `~/.kipivo/runs/<run_id>/attachments/`，严格校验单文件与总字节上限、剥离路径分隔符（防 `../` 穿越），并将只读附件目录信息提供给 `AgentExecutor`；
  - 终态清理时一并清除 `attachments/`。

### 2.3 三端上传与预览体验（`packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- Web / Desktop：输入框支持拖拽、选择文件与剪贴板粘贴图片（`Cmd+V`）；消息流与 `DiffReviewPane` 支持图片缩略图预览与文件下载。
- Mobile：支持从相册/拍照与系统文件选择器上传附件，并在对话流/Run 详情中查看图片预览与文件摘要。
- M8 的 IM 渠道与 M9 的云端 Sandbox 自动复用同一套 `files` 存储与鉴权链路。

## 3. 验收标准

1. `packages/protocol/fixtures/ws-messages.json` 覆盖带 `attachment_ids` 的 `run.start`，TS（Zod）与 Rust（serde）双向测试全绿。
2. `apps/api` 单测覆盖：文件上传/下载（`LocalFsAdapter`）、跨空间越权下载被拒、超限文件与危险 MIME 拦截、SVG/HTML 防同源 XSS 响应头。
3. `crates/runner` 单测覆盖：附件流式拉取、文件名路径穿越清洗、超限拒绝与终态自动清理。
4. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿。
