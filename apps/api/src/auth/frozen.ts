import { getSessionCookie } from "better-auth/cookies";
import { ORPCError } from "@orpc/server";
import { and, eq, gt } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { frozenSessions, user } from "@kipivo/db/schema";
import type { Auth } from "./auth";

const authDatabases = new WeakMap<Auth, Db>();
export const sessionDigest = (token: string) =>
  new Bun.CryptoHasher("sha256").update(token).digest("hex");

export function bindAuthDatabase(auth: Auth, db: Db) {
  authDatabases.set(auth, db);
}

export async function isFrozen(db: Db | Tx, userId: string, lock = false) {
  const query = db.select({ frozenAt: user.frozenAt }).from(user).where(eq(user.id, userId));
  const [row] = await (lock ? query.for("no key update") : query);
  return !!row?.frozenAt;
}

export async function assertAccountActive(auth: Auth, userId: string) {
  const db = authDatabases.get(auth);
  if (db && (await isFrozen(db, userId))) throw new ORPCError("FORBIDDEN");
}

export async function rejectFrozenCredential(auth: Auth, headers: Headers) {
  const db = authDatabases.get(auth);
  const signed =
    headers.get("authorization")?.match(/^Bearer ([^\s]{1,512})$/i)?.[1] ??
    getSessionCookie(headers);
  const token = signed?.split(".")[0];
  if (!db || !token || !/^[\w-]{20,160}$/.test(token)) return;
  const [row] = await db
    .select({ hash: frozenSessions.tokenHash })
    .from(frozenSessions)
    .where(
      and(
        eq(frozenSessions.tokenHash, sessionDigest(token)),
        gt(frozenSessions.expiresAt, new Date()),
      ),
    );
  if (row) throw new ORPCError("FORBIDDEN");
}
