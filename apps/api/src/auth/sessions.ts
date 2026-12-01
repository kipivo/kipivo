import { ORPCError } from "@orpc/server";
import { and, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import { session, user } from "@kipivo/db/schema";
import { audit } from "../observability";

export async function limitSessions(db: Db, userId: string, max: number) {
  const revoked = await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("no key update");
    const excess = await tx
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())))
      .orderBy(desc(session.createdAt), desc(session.id))
      .offset(max);
    if (!excess.length) return [];
    return tx
      .delete(session)
      .where(
        inArray(
          session.id,
          excess.map(({ id }) => id),
        ),
      )
      .returning({ id: session.id });
  });
  for (const row of revoked)
    audit("session_limit_revoked", { user_id: userId, session_id: row.id });
}

export async function listSessions(db: Db, userId: string, current: string) {
  const rows = await db
    .select({
      id: session.id,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      userAgent: session.userAgent,
      ipAddress: session.ipAddress,
    })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date())))
    .orderBy(desc(session.createdAt), desc(session.id));
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    current: row.id === current,
  }));
}

export async function sessionStillActive(db: Db, userId: string, sessionId: string) {
  const [active] = await db
    .select({ id: session.id })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .where(
      and(
        eq(session.id, sessionId),
        eq(user.id, userId),
        isNull(user.frozenAt),
        gt(session.expiresAt, new Date()),
      ),
    );
  return !!active;
}

export async function revokeSession(db: Db, userId: string, id: string) {
  const [row] = await db
    .delete(session)
    .where(and(eq(session.userId, userId), eq(session.id, id)))
    .returning({ id: session.id });
  if (!row) throw new ORPCError("NOT_FOUND");
  audit("session_revoked", { user_id: userId, session_id: id });
}

export async function revokeOtherSessions(db: Db, userId: string, current: string) {
  const removed = await db
    .delete(session)
    .where(and(eq(session.userId, userId), ne(session.id, current)))
    .returning({ id: session.id });
  audit("other_sessions_revoked", { user_id: userId, revoked_count: removed.length });
}
