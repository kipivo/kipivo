import { and, eq, isNotNull } from "drizzle-orm";
import type { Database } from "./index";
import { account, user } from "./schema";

const fields = {
  id: account.id,
  provider: account.providerId,
  hasPassword: isNotNull(account.password),
};

export function loginMethods(db: Database, owner: string) {
  return db.select(fields).from(account).where(eq(account.userId, owner));
}

// Serialize competing removals for one user. A disabled provider cannot
// serve as the user's only remaining way back into the workspace.
export function removeLoginMethod(
  db: Database,
  owner: string,
  id: string,
  enabled: readonly string[],
) {
  return db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, owner)).for("update");
    const methods = await tx.select(fields).from(account).where(eq(account.userId, owner));
    const target = methods.find((item) => item.id === id);
    if (!target || !["google", "github"].includes(target.provider)) return "missing";
    if (
      !methods.some(
        (m) =>
          m.id !== id &&
          (m.provider === "credential" ? m.hasPassword : enabled.includes(m.provider)),
      )
    )
      return "last";
    await tx.delete(account).where(and(eq(account.id, id), eq(account.userId, owner)));
    return "ok";
  });
}

export function deleteUserAccount(db: Database, owner: string) {
  return db.transaction(async (tx) => {
    const deleted = await tx.delete(user).where(eq(user.id, owner)).returning({ id: user.id });
    return deleted.length > 0;
  });
}
