import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, or, sql } from "drizzle-orm";
import type { Db } from "@kipivo/db/factory";
import * as schema from "@kipivo/db/schema";
import { audit } from "../observability";
import type { StorageAdapter } from "../storage/adapter";
import { requireOwnershipTransfer } from "../access";
import { deleteWorkspaceData, finishWorkspaceDeletion } from "../workspaces/purge";
import { consumePasskeyProof, verifyPasswordFactor } from "./step-up";
import type { Auth } from "./auth";

export async function hasPassword(db: Db, userId: string) {
  const [record] = await db
    .select({ password: schema.account.password })
    .from(schema.account)
    .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")));
  return !!record?.password;
}

export async function deleteAccount(
  db: Db,
  auth: Auth,
  actor: { userId: string; sessionId: string; headers: Headers },
  { password, proof }: RpcInput["account"]["delete"],
  revoke: (id: string) => Promise<unknown>,
  storage?: StorageAdapter,
) {
  const { userId } = actor;
  const passwordHash =
    proof && proof.kind !== "passkey" && (await verifyPasswordFactor(db, auth, actor, proof));
  const runnerIds = await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: schema.user.id, twoFactorEnabled: schema.user.twoFactorEnabled })
      .from(schema.user)
      .where(eq(schema.user.id, userId))
      .for("update");
    if (!owner) throw new ORPCError("UNAUTHORIZED");
    const [credential] = await tx
      .select({ password: schema.account.password })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")))
      .for("update");
    if (owner.twoFactorEnabled && !proof) throw new ORPCError("FORBIDDEN");
    if (proof?.kind === "passkey") await consumePasskeyProof(tx, actor, "delete", proof.token);
    else if (proof) {
      if (!passwordHash || credential?.password !== passwordHash) throw new ORPCError("FORBIDDEN");
    } else if (
      credential?.password &&
      (!password ||
        !(await (
          await auth.$context
        ).password.verify({
          hash: credential.password,
          password,
        })))
    )
      throw new ORPCError("BAD_REQUEST");

    const owned = await tx
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.ownerId, userId))
      .orderBy(schema.workspaces.id)
      .for("no key update");
    await requireOwnershipTransfer(
      tx,
      userId,
      owned.map(({ id }) => id),
    );
    const runnerIds = await deleteWorkspaceData(
      tx,
      owned.map(({ id }) => id),
      userId,
    );
    await tx
      .delete(schema.verification)
      .where(
        or(
          eq(schema.verification.value, userId),
          and(
            sql`${schema.verification.identifier} like 'kipivo:%'`,
            sql`split_part(${schema.verification.value}, ':', 2) = ${userId}`,
          ),
        ),
      );
    await tx.delete(schema.user).where(eq(schema.user.id, userId));
    return runnerIds;
  });
  audit("account_deleted", { user_id: userId });
  await finishWorkspaceDeletion(db, runnerIds, revoke, storage);
}
