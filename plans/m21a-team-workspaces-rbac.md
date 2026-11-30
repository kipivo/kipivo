# M21A：多 Workspace、多人团队协作与 RBAC

> **执行顺序**：Wave 4 · 第 1 个（紧接 M20 之后）。
> **前置条件**：M20 已合入 `main` 且 `bun run check` 全绿。动手前先读 [AGENTS.md](../AGENTS.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、`apps/api/src/access.ts` 与 `apps/api/src/db/schema/inventory.ts`。
>
> **安全与迁移红线**：
>
> - M21A 在维护窗口一次性完成字段、部分唯一索引、成员及邀请表与回填，显式移除旧 `workspaces.owner_id` 唯一约束，同步升级 `personalWorkspace()` 并启用团队空间创建。迁移前暂停旧 API。旧版首次登录、空间列表和 OAuth 授权都会执行 `ON CONFLICT (owner_id)`，迁移后触发 PostgreSQL `42P10`。
> - 所有权限校验必须统一收口在 `apps/api/src/access.ts`，绝不依赖前端隐藏按钮代替服务端鉴权。
> - 禁止移除或降级 Workspace 的最后一个 `owner`；所有成员角色变更与邀请消费写入 `category=security_audit`。
> - 修改 Drizzle Schema 后统一用 `bun --filter @kipivo/api db:generate` 生成迁移，不手写迁移快照。

## 1. 目标

将 Kipivo 从「单人单个人空间」升级为支持创建多空间、邀请协作者与三级角色（`owner` / `maintainer` / `member`）的多人团队工作空间，并正式激活 M16B 左侧边栏的多空间切换体验。

## 2. 交付清单（施工级明细）

### 2.1 多空间与成员 Schema 迁移（`apps/api/src/db/schema/` + `db:generate`）

- **解除 `workspaces.owner_id` 唯一约束（`inventory.ts`）**：
  - `workspaces` 移除 `ownerId` 上的 `.unique()`，新增 `isPersonal: boolean("is_personal").notNull().default(false)` 与部分唯一索引 `uniqueIndex("workspaces_personal_owner_idx").on(table.ownerId).where(sql\`${table.isPersonal} = true\`)`；
  - 迁移脚本将所有既有 `workspaces` 标记 `is_personal = true`，并在 `workspace_members` 中为每条现有记录自动回填 `(workspace_id, owner_id, 'owner')`；
  - 更新 `apps/api/src/access.ts` 的 `personalWorkspace()` 使用部分唯一冲突条件。
- **团队成员与邀请表**：
  - `workspace_members`：`workspace_id, user_id, role ('owner' | 'maintainer' | 'member'), joined_at`（联合主键 `(workspace_id, user_id)` + `user_id` 索引）；
  - `workspace_invitations`：`id, workspace_id, email, role ('maintainer' | 'member'), token_hash, invited_by, expires_at, accepted_at, created_at`（`token_hash` 唯一键，7 天过期，单次消费）。

### 2.2 全站权限收口（`apps/api/src/access.ts` + `apps/api/src/rpc/` + `apps/api/src/sse.ts`）

- 升级 `access.ts`：用 `requireWorkspaceAccess(db, userId, workspaceId, minRole)` 替换原先写死的 `eq(workspaces.ownerId, userId)`，同步更新 `ownedProject` / `ownedTask` / `ownedRun` / `ownedRunner` / SSE 订阅鉴权 / 文件下载鉴权 / IM 审批回调鉴权：
  - **`owner`**：全部权限 + 创建/删除团队空间 + 成员增删与角色调整 + 空间级密钥/预算管理；
  - **`maintainer`**：管理 Bot / Project / Runner / MCP / Skills / Webhooks + 审批高危工具与代码合并/PR；
  - **`member`**：查看空间资产、与 Bot 对话、派活、查看 Run/Diff/日志、提交行级批注反馈；**不可**吊销 Runner、修改空间级密钥/预算、审批他人合并（除非项目策略允许）或删除空间。
- 账号删除（`apps/api/src/auth/delete-account.ts`）同步适配：若用户是某多人空间唯一 `owner` 且仍有其他成员，拒绝删号并提示先转让 `owner` 或解散空间。
- `workspaces.owner_id` 保留为主所有者和后台预算归属账号，RBAC 由 `workspace_members` 决定。多人空间的主所有者在账号删除、降级或退出前须先显式交接给现有另一位 `owner`。个人 BYOK、MCP 凭证留在原账号，由接任者重新配置。账号注销保留其他团队的附件、Run 输入与行级批注，移除其作者标识。

### 2.3 oRPC 契约与多端 UI（`packages/protocol` + `packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`）

- 新增 oRPC：
  - `workspaces.create({ name })`（创建团队空间并自动将创建者设为 `owner`）；
  - `workspaces.listMembers({ workspaceId })`；
  - `workspaces.inviteMember({ workspaceId, email, role })`（返回一次性邀请链接，配置 `EmailAdapter` 时可选发邮件）；
  - `workspaces.acceptInvitation({ token })`（校验登录账号邮箱匹配、未过期、未消费，原子写入 `workspace_members`）；
  - `workspaces.updateMemberRole({ workspaceId, userId, role })`；
  - `workspaces.removeMember({ workspaceId, userId })`。
  - `workspaces.transferOwnership({ workspaceId, toUserId })`（仅当前主所有者可调用，目标必须为另一位现有所有者，记录安全审计）。
- **前端界面**：
  - Web 新增 `/invitations/$token` 接受邀请页（未登录先跳登录并在登录后自动回跳）；
  - Web / Desktop 左侧 Sidebar 的空间切换器支持切换全部已加入空间与「新建空间」，Settings 页新增「成员与邀请」面板（按当前用户角色展示操作，服务端兜底鉴权）；
  - Mobile 同步支持在设置/顶栏切换 Workspace，查看团队空间任务与审批。

## 3. 验收标准

1. `apps/api` 单测覆盖：
   - 迁移后同一用户可创建多个 Workspace，`personalWorkspace()` 仍幂等仅建 1 个个人空间；
   - `owner / maintainer / member` 三档权限矩阵穷举（`member` 尝试吊销 Runner / 改空间预算 / 删空间返回 `403`；不能移除或降级最后一个 `owner`）；
   - 邀请链接单次接受、过期拒收、邮箱不匹配拒收、重复消费拒收；
   - 多人空间唯一 `owner` 在还有其他成员时尝试 `account.delete` 被安全拒绝；
   - SSE 订阅与文件下载支持团队成员访问、跨未加入空间拦截返回 `404/403`。
2. `bun run check`、`bunx turbo run typecheck build`、`bun run test:e2e` 全绿；Mobile typecheck/Android export 与 Desktop cargo check/test 全绿。
