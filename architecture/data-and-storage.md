# 数据模型与存储

[架构总览](../ARCHITECTURE.md)

## 数据模型

UUID 主键由应用以 `Bun.randomUUIDv7()` 生成，Better Auth 采用同一策略。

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

## 工作区权限

用户权限统一由 `apps/api/src/access.ts` 基于成员角色校验，覆盖 RPC、SSE、文件和 IM 回调。成员可发起任务并提交反馈，维护者可管理工作空间资产及审批，所有者负责成员和工作空间策略。工作空间至少保留一位所有者。主所有者经 `workspaces.transferOwnership` 显式向另一位现有所有者交接。空间仍有其他成员时，交接先于主所有者退出或注销。交接与成员变更写安全审计，个人 BYOK 和 MCP 凭证继续归原账号，交接会解除团队空间对原主所有者凭证的引用。注销账号会清除个人空间并移除团队附件、Run 输入和行级批注中的账号标识，团队内容继续归该团队。M21A 在维护窗口一次完成旧工作空间和所有者成员回填、索引替换及新版 API 切换。

## 文件与产物存储

文件内容由 API 的存储适配器保存。单机可通过 `KIPIVO_STORAGE_DIR` 覆盖默认目录，配置 `KIPIVO_STORAGE_BUCKET` 后使用 Bun S3 客户端及其 `S3_*` 连接配置，可通过 `KIPIVO_FILE_MAX_BYTES` 下调单文件上传上限。元数据和工作区归属持久化在 PostgreSQL。上传需要工作区授权，下载由控制面流式返回。存储键由控制面生成，文件名仅用作显示与下载。Runner 仅能拉取自己当前执行的 Run 所关联的附件，附件存入 Git 仓库外的 Run 目录。自动化检查和产物配置均从 `base_sha` 读取。`.kipivo.toml` 可用 `artifact = "reports/preview.pdf"` 指定一个预览产物，Runner 从本次 Run 的快照提交读取普通 Git 文件。超过内联上限且仍在上传限额内的完整 Diff 同样存入对象存储。大体积原始日志也沿用授权产物上传与下载。每个 Run 可通过 `POST /api/runner/runs/:runId/preview-assets` 上传最多 10 张不超过 5 MiB 的 PNG、JPEG 或 WebP。文件以 `kind: preview_asset`、`run_id` 和空 `artifact_kind` 保存。单条 `visual_preview` JSON 清单持有成对的前后文件 ID，服务端核对每个 ID 归属本次 Run。全局维护周期按过期时间分批回收文件。对象删除成功后才删除元数据，失败的对象稍后重试。Run 产物记录保留，过期文件引用清空。

文件库通过 `files.list` 按 Workspace 和文件类型分页，`files.delete` 在锁定文件行后先删除对象。成功后清理附件引用、Run 产物文件引用和视觉预览清单。存储失败时保留元数据与引用，登记到既有到期回收流程重试。Web 与 Desktop 共用 `/console/workspaces/$workspaceId/files`，Mobile 从 Discover 打开文件库。

## 工作区导出

- `GET /api/workspaces/:workspaceId/export` 经用户会话校验 Workspace 所有权。`kipivo backup export` 使用独立的同源浏览器授权，由所有者逐次确认目标 Workspace。短时授权以随机秘密的摘要绑定请求，原子消费一次，作用域仅为当前 Workspace 的流式导出。Runner 凭证继续仅供现有 Runner 端点使用。CLI 在 Unix 上以 `0600` 创建归档文件。
- Workspace 归档与 Bot 模板按字段白名单构建。系统凭证、加密密文、OAuth token、Runner token、Webhook secret 均排除。归档保留对话 Markdown、Memory、Skills、Bot 配置和提示词的自由文本，并统一清理可识别的 Bearer、API key、token 与 PEM 私钥格式。归档提示用户妥善保管可能曾手动写入自由文本的个人秘密。

## 搜索、收件箱与工作区偏好

- 搜索先校验 Workspace 所有权，再按数据自身的 Workspace 归属过滤。PostgreSQL 使用 `pg_trgm` 与 `simple` tsvector 的 GIN 索引。响应只含有界纯文本片段和控制面生成的站内目标。
- 通知按用户和 Workspace 保存，唯一事件键防止重复。站内通知落库后通过 Workspace SSE 失效。免打扰按用户选择的 IANA 时区计算，常规推送静默，待审批等紧急通知继续发送。
- Prompt Snippets 支持个人与工作区作用域。项目可以配置默认模型和审批模式，审批仍执行 Workspace 硬阻止规则。Bot 置顶和稍后处理由所有者管理。日程复用 `mode` 和 `ends_at`，静默模式保留巡检报告，明确无变化才抑制提示。
