import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import { files, messages, tasks } from "@kipivo/db/schema";
import { log, safeError } from "../observability";
import type { StorageAdapter } from "./adapter";
import { detachExpiredPreviewAssets } from "./visual-preview";

type File = Pick<typeof files.$inferSelect, "id" | "kind" | "runId">;
export const fileDeleteRetryMs = 5 * 60_000;

export async function detachFileReferences(tx: Tx, rows: readonly File[]) {
  const attachments = rows.filter(({ kind }) => kind === "attachment");
  for (const { id } of attachments) {
    await tx
      .update(tasks)
      .set({ fileIds: sql`array_remove(${tasks.fileIds}, ${id}::uuid)` })
      .where(sql`${tasks.fileIds} @> ARRAY[${id}::uuid]`);
    await tx
      .update(messages)
      .set({ fileIds: sql`array_remove(${messages.fileIds}, ${id}::uuid)` })
      .where(sql`${messages.fileIds} @> ARRAY[${id}::uuid]`);
  }
  await detachExpiredPreviewAssets(
    tx,
    rows.flatMap(({ id, kind, runId }) =>
      kind === "preview_asset" && runId ? [{ id, runId }] : [],
    ),
  );
}

export async function listLibraryFiles(
  db: Db,
  userId: string,
  { workspaceId, cursor, limit = 20, kind }: RpcInput["files"]["list"],
) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const data = await db
    .select({
      id: files.id,
      filename: files.filename,
      mimeType: files.mimeType,
      sizeBytes: files.sizeBytes,
      sha256: files.sha256,
      kind: files.kind,
      runId: files.runId,
      createdAt: files.createdAt,
      expiresAt: files.expiresAt,
    })
    .from(files)
    .where(
      and(
        eq(files.workspaceId, workspaceId),
        or(isNull(files.expiresAt), gt(files.expiresAt, new Date())),
        kind ? eq(files.kind, kind) : undefined,
        cursor ? lt(files.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(files.id))
    .limit(limit + 1);
  const items = data.slice(0, limit).map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  }));
  return { items, nextCursor: data.length > limit ? items.at(-1)!.id : null };
}

export async function deleteLibraryFile(
  db: Db,
  storage: StorageAdapter,
  userId: string,
  { workspaceId, fileId }: RpcInput["files"]["delete"],
) {
  const deleted = await db.transaction(async (tx) => {
    await requireWorkspaceAccess(tx, userId, workspaceId, "maintainer", true);
    const [row] = await tx
      .select()
      .from(files)
      .where(and(eq(files.workspaceId, workspaceId), eq(files.id, fileId)))
      .for("update");
    if (!row) throw new ORPCError("NOT_FOUND");
    try {
      await storage.delete(row.storageKey);
    } catch (error) {
      log("error", "library_file_delete_failed", { file_id: row.id, ...safeError(error) });
      const now = new Date();
      await tx
        .update(files)
        .set({ expiresAt: now, purgeRetryAt: new Date(now.getTime() + fileDeleteRetryMs) })
        .where(eq(files.id, row.id));
      return false;
    }
    await tx.delete(files).where(eq(files.id, row.id));
    await detachFileReferences(tx, [row]);
    return true;
  });
  if (!deleted) throw new ORPCError("BAD_GATEWAY");
}
