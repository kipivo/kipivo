import { ORPCError } from "@orpc/server";
import { and, eq, gt, lte } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { ownedProject, requireWorkspaceAccess, workspaceMembership } from "./access";
import type { Db } from "@kipivo/db/factory";
import { projects, promptLinks, workspaceMembers } from "@kipivo/db/schema";
import { credentialsVault } from "./integrations/credentials";

const retentionMs = 7 * 86_400_000;
export const promptLinkVaultPurpose = "prompt-link-drafts";
export const promptLinkContext = (row: {
  workspaceId: string;
  projectId: string;
  refHash: string;
}) => `${row.workspaceId}:${row.projectId}:${row.refHash}`;
const hashReference = (ref: string) => createHash("sha256").update(ref).digest("hex");

export function createPromptLinks(db: Db, secret: string) {
  const vault = credentialsVault(secret, promptLinkVaultPurpose);
  return {
    async create(userId: string, { projectId, text }: { projectId: string; text: string }) {
      const ref = randomBytes(32).toString("base64url");
      await db.transaction(async (tx) => {
        const { workspaceId } = await ownedProject(tx, userId, projectId);
        await requireWorkspaceAccess(tx, userId, workspaceId, "member", true);
        const identity = { workspaceId, projectId, refHash: hashReference(ref) };
        await tx.insert(promptLinks).values({
          ...identity,
          createdByUserId: userId,
          expiresAt: new Date(Date.now() + retentionMs),
          encryptedText: vault.seal(text, promptLinkContext(identity)),
        });
      });
      return { ref };
    },
    async resolve(userId: string, ref: string) {
      const [row] = await db
        .select({
          workspaceId: promptLinks.workspaceId,
          projectId: promptLinks.projectId,
          refHash: promptLinks.refHash,
          encryptedText: promptLinks.encryptedText,
        })
        .from(promptLinks)
        .innerJoin(
          projects,
          and(
            eq(projects.id, promptLinks.projectId),
            eq(projects.workspaceId, promptLinks.workspaceId),
          ),
        )
        .innerJoin(workspaceMembers, workspaceMembership(userId, projects.workspaceId))
        .where(
          and(eq(promptLinks.refHash, hashReference(ref)), gt(promptLinks.expiresAt, new Date())),
        );
      if (!row) throw new ORPCError("NOT_FOUND");
      return {
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        text: vault.open(row.encryptedText, promptLinkContext(row)),
      };
    },
  };
}

export async function purgeExpiredPromptLinks(db: Db, now: Date) {
  await db.delete(promptLinks).where(lte(promptLinks.expiresAt, now));
}
