import { z } from "zod";
import { id, label } from "./run";

export const workspaceRole = z.enum(["member", "maintainer", "owner"]);
export const invitedWorkspaceRole = workspaceRole.exclude(["owner"]);
export const workspace = z.object({
  id,
  name: label,
  // Existing API fixtures and older servers omit these fields.
  isPersonal: z.boolean().optional(),
  role: workspaceRole.optional(),
  primaryOwnerId: id.optional(),
  isPrimaryOwner: z.boolean().optional(),
});
export const workspaceMember = z.object({
  userId: id,
  name: z.string(),
  email: z.email(),
  role: workspaceRole,
  joinedAt: z.iso.datetime(),
});
export const invitationToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
