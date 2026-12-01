import { ORPCError } from "@orpc/server";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { sessionDigest } from "../auth/frozen";
import type { Tx } from "@kipivo/db/factory";
import {
  frozenSessions,
  runnerTokens,
  runners,
  session,
  user,
  workspaceMembers,
  workspaces,
} from "@kipivo/db/schema";

export async function freezeAccount(tx: Tx, targetId: string, frozen: boolean) {
  const [target] = await tx
    .select({ id: user.id, frozenAt: user.frozenAt })
    .from(user)
    .where(eq(user.id, targetId))
    .for("no key update");
  if (!target) throw new ORPCError("NOT_FOUND");
  if (!!target.frozenAt === frozen) return [];
  const now = new Date();
  await tx
    .update(user)
    .set({ frozenAt: frozen ? now : null })
    .where(eq(user.id, targetId));
  if (!frozen) return [];
  const ended = await tx
    .delete(session)
    .where(eq(session.userId, targetId))
    .returning({ token: session.token, expiresAt: session.expiresAt });
  const hashes = ended
    .filter(({ expiresAt }) => expiresAt > now)
    .map(({ token, expiresAt }) => ({ tokenHash: sessionDigest(token), expiresAt }));
  if (hashes.length) await tx.insert(frozenSessions).values(hashes).onConflictDoNothing();
  const affected = tx
    .select({ id: runners.id })
    .from(runners)
    .innerJoin(workspaces, eq(workspaces.id, runners.workspaceId))
    .leftJoin(
      workspaceMembers,
      and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, targetId)),
    )
    .where(
      or(
        and(eq(workspaces.isPersonal, true), eq(workspaces.ownerId, targetId)),
        and(eq(runners.kind, "local"), eq(runners.registeredByUserId, targetId)),
        and(
          eq(workspaces.isPersonal, false),
          eq(runners.kind, "local"),
          isNull(runners.registeredByUserId),
          inArray(workspaceMembers.role, ["owner", "maintainer"]),
        ),
      ),
    );
  const revoked = await tx
    .update(runnerTokens)
    .set({ revokedAt: now, frozenAt: now })
    .where(and(inArray(runnerTokens.runnerId, affected), isNull(runnerTokens.revokedAt)))
    .returning({ id: runnerTokens.runnerId });
  return revoked.map(({ id }) => id).sort();
}
