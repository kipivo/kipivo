import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import { isFrozen } from "../auth/frozen";
import type { Db, Tx } from "@kipivo/db/factory";
import { runnerTokens, runners } from "@kipivo/db/schema";

const hash = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

export async function registerRunner(
  tx: Tx,
  workspaceId: string,
  name: string,
  registeredByUserId: string,
) {
  if (await isFrozen(tx, registeredByUserId, true)) throw new ORPCError("FORBIDDEN");
  const [runner] = await tx
    .insert(runners)
    .values({ workspaceId, name, registeredByUserId })
    .returning({ id: runners.id });
  if (!runner) throw new Error("Runner registration did not return an ID");
  const runnerToken = `kr_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
  const tokenPrefix = runnerToken.slice(0, 12);
  await tx
    .insert(runnerTokens)
    .values({ runnerId: runner.id, tokenHash: hash(runnerToken), tokenPrefix });
  return { runnerId: runner.id, runnerToken, tokenPrefix };
}

export async function authenticateRunner(db: Db | Tx, headers: Headers) {
  const token = /^Bearer (kr_[\w-]{43})$/i.exec(headers.get("authorization") ?? "")?.[1];
  if (!token) throw new ORPCError("UNAUTHORIZED");
  const [row] = await db
    .select({
      id: runners.id,
      workspaceId: runners.workspaceId,
      kind: runners.kind,
      revokedAt: runnerTokens.revokedAt,
      frozenAt: runnerTokens.frozenAt,
    })
    .from(runnerTokens)
    .innerJoin(runners, eq(runners.id, runnerTokens.runnerId))
    .where(eq(runnerTokens.tokenHash, hash(token)));
  if (row?.frozenAt) throw new ORPCError("FORBIDDEN");
  if (!row || row.revokedAt) throw new ORPCError("UNAUTHORIZED");
  const { id, workspaceId, kind } = row;
  return { id, workspaceId, kind };
}
