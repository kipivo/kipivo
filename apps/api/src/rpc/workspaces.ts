import { createHash, randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import {
  joinedWorkspaces,
  lockWorkspace,
  personalWorkspace,
  requireWorkspaceAccess,
} from "../access";
import type { EmailAdapter } from "../auth/email";
import type { BotServices } from "../bots/bots";
import type { Tx } from "@kipivo/db/factory";
import {
  botCapabilities,
  bots,
  connections,
  mcpServers,
  mcpServerWorkspaces,
  user,
  workspaceInvitations,
  workspaceMembers,
  workspaceOverrides,
  workspaces,
} from "@kipivo/db/schema";
import { audit, log } from "../observability";
import type { StorageAdapter } from "../storage/adapter";
import { deleteWorkspaceData, finishWorkspaceDeletion } from "../workspaces/purge";
import type { ProtectedApi } from "./implementers";

const invitationLifetime = 7 * 24 * 60 * 60 * 1000;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const memberKey = (workspaceId: string, userId: string) =>
  and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId));

function requireTeam(workspace: { isPersonal: boolean }) {
  if (workspace.isPersonal) throw new ORPCError("FORBIDDEN");
}

async function memberRole(tx: Tx, workspaceId: string, userId: string) {
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(memberKey(workspaceId, userId));
  if (!member) throw new ORPCError("NOT_FOUND");
  return member.role;
}

export function workspaceRoutes(
  api: ProtectedApi,
  { db, realtime, gateway }: BotServices,
  { baseUrl, email, storage }: { baseUrl: string; email?: EmailAdapter; storage?: StorageAdapter },
) {
  async function changed(event: string, workspaceId: string, userId: string, target?: string) {
    audit(event, { workspace_id: workspaceId, user_id: userId, target_user_id: target ?? null });
    await realtime.changed(workspaceId);
  }

  return {
    list: api.workspaces.list.handler(async ({ context }) => {
      await personalWorkspace(db, context.userId);
      return joinedWorkspaces(db, context.userId);
    }),
    create: api.workspaces.create.handler(async ({ context, input }) => {
      const workspace = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(workspaces)
          .values({ ownerId: context.userId, name: input.name })
          .returning();
        if (!row) throw new Error("Workspace creation did not return a row");
        await tx
          .insert(workspaceMembers)
          .values({ workspaceId: row.id, userId: context.userId, role: "owner" });
        return {
          id: row.id,
          name: row.name,
          isPersonal: false,
          primaryOwnerId: row.ownerId,
          role: "owner" as const,
        };
      });
      await changed("workspace_created", workspace.id, context.userId);
      return workspace;
    }),
    delete: api.workspaces.delete.handler(async ({ context, input }) => {
      const runnerIds = await db.transaction(async (tx) => {
        requireTeam(await lockWorkspace(tx, context.userId, input.workspaceId, "owner"));
        return deleteWorkspaceData(tx, [input.workspaceId]);
      });
      await finishWorkspaceDeletion(db, runnerIds, (id) => gateway.revoke(id), storage);
      await changed("workspace_deleted", input.workspaceId, context.userId);
      return {};
    }),
    listMembers: api.workspaces.listMembers.handler(async ({ context, input }) => {
      await requireWorkspaceAccess(db, context.userId, input.workspaceId);
      const rows = await db
        .select({
          userId: user.id,
          name: user.name,
          email: user.email,
          role: workspaceMembers.role,
          joinedAt: workspaceMembers.joinedAt,
        })
        .from(workspaceMembers)
        .innerJoin(user, eq(user.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.workspaceId, input.workspaceId))
        .orderBy(asc(workspaceMembers.joinedAt), asc(user.id));
      return rows.map((row) => ({ ...row, joinedAt: row.joinedAt.toISOString() }));
    }),
    inviteMember: api.workspaces.inviteMember.handler(async ({ context, input }) => {
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + invitationLifetime);
      const name = await db.transaction(async (tx) => {
        const workspace = await lockWorkspace(tx, context.userId, input.workspaceId, "owner");
        requireTeam(workspace);
        await tx.insert(workspaceInvitations).values({
          workspaceId: input.workspaceId,
          email: input.email,
          role: input.role,
          tokenHash: hashToken(token),
          invitedBy: context.userId,
          expiresAt,
        });
        return workspace.name;
      });
      audit("workspace_invitation_created", {
        workspace_id: input.workspaceId,
        user_id: context.userId,
      });
      const url = new URL(`/invitations/${token}`, baseUrl).href;
      let emailSent = false;
      if (input.sendEmail && email?.sendWorkspaceInvitation) {
        try {
          await email.sendWorkspaceInvitation({ to: input.email, workspaceName: name, url });
          emailSent = true;
        } catch {
          log("warn", "workspace_invitation_email_failed");
        }
      }
      return { url, expiresAt: expiresAt.toISOString(), emailSent };
    }),
    acceptInvitation: api.workspaces.acceptInvitation.handler(async ({ context, input }) => {
      const workspace = await db.transaction(async (tx) => {
        const [recipient] = await tx
          .select({ email: user.email })
          .from(user)
          .where(eq(user.id, context.userId))
          .for("share");
        const [invitation] = await tx
          .select()
          .from(workspaceInvitations)
          .where(eq(workspaceInvitations.tokenHash, hashToken(input.token)));
        if (
          !recipient ||
          !invitation?.invitedBy ||
          invitation.email !== recipient.email.toLowerCase()
        )
          throw new ORPCError("NOT_FOUND");
        const row = await lockWorkspace(tx, invitation.invitedBy, invitation.workspaceId, "owner");
        requireTeam(row);
        const now = new Date();
        const [consumed] = await tx
          .update(workspaceInvitations)
          .set({ acceptedAt: now })
          .where(
            and(
              eq(workspaceInvitations.id, invitation.id),
              isNull(workspaceInvitations.acceptedAt),
              gt(workspaceInvitations.expiresAt, now),
            ),
          )
          .returning({ id: workspaceInvitations.id });
        if (!consumed) throw new ORPCError("NOT_FOUND");
        await tx
          .insert(workspaceMembers)
          .values({
            workspaceId: row.id,
            userId: context.userId,
            role: invitation.role,
          })
          .onConflictDoNothing();
        const role = await memberRole(tx, row.id, context.userId);
        return { id: row.id, name: row.name, isPersonal: false, primaryOwnerId: row.ownerId, role };
      });
      await changed("workspace_invitation_accepted", workspace.id, context.userId);
      return workspace;
    }),
    updateMemberRole: api.workspaces.updateMemberRole.handler(async ({ context, input }) => {
      await db.transaction(async (tx) => {
        const workspace = await lockWorkspace(tx, context.userId, input.workspaceId, "owner");
        requireTeam(workspace);
        if (workspace.ownerId === input.userId && input.role !== "owner")
          throw new ORPCError("CONFLICT", {
            data: { code: "workspace_ownership_transfer_required" },
          });
        const previous = await memberRole(tx, workspace.id, input.userId);
        if (previous !== input.role)
          await tx
            .update(workspaceMembers)
            .set({ role: input.role })
            .where(memberKey(workspace.id, input.userId));
      });
      await changed(
        "workspace_member_role_changed",
        input.workspaceId,
        context.userId,
        input.userId,
      );
      return {};
    }),
    removeMember: api.workspaces.removeMember.handler(async ({ context, input }) => {
      await db.transaction(async (tx) => {
        const workspace = await lockWorkspace(
          tx,
          context.userId,
          input.workspaceId,
          context.userId === input.userId ? "member" : "owner",
        );
        requireTeam(workspace);
        if (workspace.ownerId === input.userId)
          throw new ORPCError("CONFLICT", {
            data: { code: "workspace_ownership_transfer_required" },
          });
        const [removed] = await tx
          .delete(workspaceMembers)
          .where(memberKey(workspace.id, input.userId))
          .returning();
        if (!removed) throw new ORPCError("NOT_FOUND");
      });
      await changed("workspace_member_removed", input.workspaceId, context.userId, input.userId);
      return {};
    }),
    transferOwnership: api.workspaces.transferOwnership.handler(async ({ context, input }) => {
      await db.transaction(async (tx) => {
        await requireWorkspaceAccess(tx, context.userId, input.workspaceId, "owner");
        const [target] = await tx
          .select({ id: user.id })
          .from(user)
          .where(eq(user.id, input.toUserId))
          .for("key share");
        if (!target) throw new ORPCError("NOT_FOUND");
        const workspace = await lockWorkspace(tx, context.userId, input.workspaceId, "owner");
        requireTeam(workspace);
        if (workspace.ownerId !== context.userId) throw new ORPCError("FORBIDDEN");
        if (
          input.toUserId === context.userId ||
          (await memberRole(tx, workspace.id, input.toUserId)) !== "owner"
        )
          throw new ORPCError("BAD_REQUEST");
        const previousCredentials = tx
          .select({ id: mcpServers.id })
          .from(mcpServers)
          .where(eq(mcpServers.ownerId, context.userId));
        await tx
          .delete(botCapabilities)
          .where(
            and(
              inArray(botCapabilities.serverId, previousCredentials),
              inArray(
                botCapabilities.botId,
                tx.select({ id: bots.id }).from(bots).where(eq(bots.workspaceId, workspace.id)),
              ),
            ),
          );
        await tx
          .delete(connections)
          .where(
            and(
              eq(connections.workspaceId, workspace.id),
              inArray(connections.serverId, previousCredentials),
            ),
          );
        await tx
          .delete(mcpServerWorkspaces)
          .where(
            and(
              eq(mcpServerWorkspaces.workspaceId, workspace.id),
              inArray(mcpServerWorkspaces.serverId, previousCredentials),
            ),
          );
        await tx
          .update(workspaces)
          .set({ ownerId: input.toUserId })
          .where(eq(workspaces.id, workspace.id));
        await tx
          .update(workspaceOverrides)
          .set({ credentialId: null, updatedAt: new Date() })
          .where(eq(workspaceOverrides.workspaceId, workspace.id));
      });
      await changed(
        "workspace_ownership_transferred",
        input.workspaceId,
        context.userId,
        input.toUserId,
      );
      return {};
    }),
  };
}
