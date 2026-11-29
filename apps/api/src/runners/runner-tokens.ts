import { ORPCError } from "@orpc/server";
import { and, eq, isNull } from "drizzle-orm";
import type { Db, Tx } from "../db";
import { runnerTokens, runners } from "../db/schema";

const hash = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

export async function registerRunner(tx: Tx, workspaceId: string, name: string) {
  const [runner] = await tx
    .insert(runners)
    .values({ workspaceId, name })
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
    .select({ id: runners.id, workspaceId: runners.workspaceId, kind: runners.kind })
    .from(runnerTokens)
    .innerJoin(runners, eq(runners.id, runnerTokens.runnerId))
    .where(and(eq(runnerTokens.tokenHash, hash(token)), isNull(runnerTokens.revokedAt)));
  if (!row) throw new ORPCError("UNAUTHORIZED");
  return row;
}
