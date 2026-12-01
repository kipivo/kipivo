import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, or } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import type { Db } from "@kipivo/db/factory";
import { promptSnippets } from "@kipivo/db/schema";

const dto = ({
  id,
  workspaceId,
  slug,
  title,
  template,
  scope,
  createdAt,
}: typeof promptSnippets.$inferSelect) => ({
  id,
  workspaceId,
  slug,
  title,
  template,
  scope,
  createdAt: createdAt.toISOString(),
});

export async function listSnippets(db: Db, userId: string, workspaceId: string) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const rows = await db
    .select()
    .from(promptSnippets)
    .where(
      and(
        eq(promptSnippets.workspaceId, workspaceId),
        or(eq(promptSnippets.scope, "workspace"), eq(promptSnippets.userId, userId)),
      ),
    )
    .orderBy(asc(promptSnippets.slug), asc(promptSnippets.id))
    .limit(200);
  return rows.map(dto);
}

export async function createSnippet(db: Db, userId: string, input: RpcInput["snippets"]["create"]) {
  await requireWorkspaceAccess(
    db,
    userId,
    input.workspaceId,
    input.scope === "workspace" ? "maintainer" : "member",
  );
  const [row] = await db
    .insert(promptSnippets)
    .values({ ...input, userId })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new ORPCError("CONFLICT");
  return dto(row);
}

export async function updateSnippet(
  db: Db,
  userId: string,
  { workspaceId, snippetId, ...input }: RpcInput["snippets"]["update"],
) {
  await requireWorkspaceAccess(
    db,
    userId,
    workspaceId,
    input.scope === "workspace" ? "maintainer" : "member",
  );
  try {
    const [row] = await db
      .update(promptSnippets)
      .set(input)
      .where(
        and(
          eq(promptSnippets.workspaceId, workspaceId),
          eq(promptSnippets.id, snippetId),
          eq(promptSnippets.userId, userId),
        ),
      )
      .returning();
    if (!row) throw new ORPCError("NOT_FOUND");
    return dto(row);
  } catch (error) {
    const cause = error && typeof error === "object" && "cause" in error ? error.cause : error;
    if (
      cause &&
      typeof cause === "object" &&
      (("errno" in cause && cause.errno === "23505") || ("code" in cause && cause.code === "23505"))
    )
      throw new ORPCError("CONFLICT");
    throw error;
  }
}

export async function removeSnippet(
  db: Db,
  userId: string,
  workspaceId: string,
  snippetId: string,
) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const [row] = await db
    .delete(promptSnippets)
    .where(
      and(
        eq(promptSnippets.workspaceId, workspaceId),
        eq(promptSnippets.id, snippetId),
        eq(promptSnippets.userId, userId),
      ),
    )
    .returning({ id: promptSnippets.id });
  if (!row) throw new ORPCError("NOT_FOUND");
  return {};
}
