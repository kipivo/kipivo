# M21A: Multi-Workspace, Team Collaboration & RBAC

> **Execution Order**: Wave 4 · #1 (immediately after M20).
> **Prerequisites**: M20 is merged into `main` and `bun run check` is completely green. Read [AGENTS.md](../../AGENTS.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), `apps/api/src/access.ts`, and `apps/api/src/db/schema/inventory.ts` before starting.
>
> **Security & Migration Guardrails**:
>
> - M21A applies columns, partial unique index, member/invitation tables, and backfill in a single maintenance window, explicitly dropping the legacy `workspaces.owner_id` unique constraint, upgrading `personalWorkspace()`, and enabling team workspace creation. Stop older API instances before migrating: legacy first-login, workspace listing, and OAuth consent execute `ON CONFLICT (owner_id)`, which triggers PostgreSQL `42P10` after migration.
> - Centralize all permission checks in `apps/api/src/access.ts`; never rely on hidden frontend buttons in place of server-side authorization.
> - Prohibit removing or demoting the last `owner` of a Workspace; log all member role changes and invitation redemptions under `category=security_audit`.
> - Generate all Drizzle schema migrations via `bun --filter @kipivo/api db:generate`; never hand-write migration snapshots.

## 1. Goals

Upgrade Kipivo from "one personal workspace per user" to multi-workspace team collaboration with invitations and three-tier roles (`owner` / `maintainer` / `member`), officially activating the multi-workspace switcher built into the M16B left sidebar.

## 2. Deliverables (Implementation Details)

### 2.1 Multi-Workspace & Membership Schema Migration (`apps/api/src/db/schema/` + `db:generate`)

- **Drop the `workspaces.owner_id` unique constraint (`inventory.ts`)**:
  - Remove `.unique()` from `ownerId` on `workspaces`, add `isPersonal: boolean("is_personal").notNull().default(false)` and partial unique index `uniqueIndex("workspaces_personal_owner_idx").on(table.ownerId).where(sql\`${table.isPersonal} = true\`)`;
  - The migration marks all existing `workspaces` as `is_personal = true` and backfills `(workspace_id, owner_id, 'owner')` into `workspace_members` for every existing row;
  - Update `personalWorkspace()` in `apps/api/src/access.ts` to target the partial unique conflict condition.
- **Team membership & invitation tables**:
  - `workspace_members`: `workspace_id, user_id, role ('owner' | 'maintainer' | 'member'), joined_at` (composite primary key `(workspace_id, user_id)` + index on `user_id`);
  - `workspace_invitations`: `id, workspace_id, email, role ('maintainer' | 'member'), token_hash, invited_by, expires_at, accepted_at, created_at` (`token_hash` unique, 7-day expiry, single-use).

### 2.2 Centralized Access Control (`apps/api/src/access.ts` + `apps/api/src/rpc/` + `apps/api/src/sse.ts`)

- Upgrade `access.ts`: replace hardcoded `eq(workspaces.ownerId, userId)` checks with `requireWorkspaceAccess(db, userId, workspaceId, minRole)`, updating `ownedProject`, `ownedTask`, `ownedRun`, `ownedRunner`, SSE subscription auth, file download auth, and IM approval callback auth:
  - **`owner`**: full permissions + create/delete team workspaces + add/remove members and change roles + workspace-level credentials/budget management;
  - **`maintainer`**: manage Bots / Projects / Runners / MCP / Skills / Webhooks + approve high-risk tools and code merges/PRs;
  - **`member`**: view workspace assets, chat with Bots, dispatch tasks, inspect Runs/Diffs/logs, and submit inline review comments; **cannot** revoke Runners, edit workspace-level credentials/budgets, approve other members' merges (unless permitted by project policy), or delete the workspace.
- Update account deletion (`apps/api/src/auth/delete-account.ts`): if the user is the sole `owner` of a multi-member workspace that still has other members, block deletion and instruct them to transfer ownership or dissolve the workspace first.
- `workspaces.owner_id` remains the primary owner and billing/budget attribution account, while RBAC is governed by `workspace_members`. The primary owner of a multi-member workspace must explicitly transfer primary ownership to another existing `owner` before deleting their account, demoting, or leaving. Personal BYOK and MCP credentials stay on the original account for the successor to reconfigure. Account deletion retains team attachments, Run inputs, and inline review comments while stripping the deleted author's identity.

### 2.3 oRPC Contracts & Multi-Platform UI (`packages/protocol` + `packages/blocks` + `apps/web` + `apps/desktop` + `apps/mobile`)

- Add oRPC procedures:
  - `workspaces.create({ name })` (creates a team workspace and assigns the creator as `owner`);
  - `workspaces.listMembers({ workspaceId })`;
  - `workspaces.inviteMember({ workspaceId, email, role })` (returns a single-use invite link, optionally sending email when `EmailAdapter` is configured);
  - `workspaces.acceptInvitation({ token })` (verifies signed-in email match, non-expiration, and single-use, atomically inserting into `workspace_members`);
  - `workspaces.updateMemberRole({ workspaceId, userId, role })`;
  - `workspaces.removeMember({ workspaceId, userId })`;
  - `workspaces.transferOwnership({ workspaceId, toUserId })` (callable only by the current primary owner; target must be another existing owner; writes a security audit record).
- **Frontend UI**:
  - Web adds `/invitations/$token` invitation acceptance page (redirects to sign-in when unauthenticated and returns automatically after login);
  - Web / Desktop left Sidebar workspace switcher lists all joined workspaces plus "New Workspace"; Settings adds a "Members & Invitations" panel (showing actions appropriate to the user's role with server-side enforcement);
  - Mobile supports switching Workspaces in settings/header to view team tasks and approvals.

## 3. Acceptance Criteria

1. `apps/api` unit tests cover:
   - Creating multiple Workspaces per user after migration while `personalWorkspace()` remains idempotent with exactly 1 personal workspace;
   - Exhaustive `owner / maintainer / member` permission matrix (`member` receives `403` when attempting to revoke Runners, edit workspace budgets, or delete the workspace; cannot remove or demote the last `owner`);
   - Single-use invitation redemption, rejecting expired invites, email mismatches, and duplicate consumption;
   - Blocking `account.delete` safely when the user is the sole `owner` of a workspace with other members;
   - SSE subscriptions and file downloads allowing team members while returning `404/403` for non-members.
2. `bun run check`, `bunx turbo run typecheck build`, and `bun run test:e2e` are green; Mobile typecheck/Android export and Desktop cargo check/test are green.
