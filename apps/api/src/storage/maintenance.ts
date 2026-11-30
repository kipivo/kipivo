import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import { accountFileDeletions, files } from "../db/schema";
import { log, safeError } from "../observability";
import type { StorageAdapter } from "./adapter";
import { detachExpiredPreviewAssets } from "./visual-preview";

const retryDelayMs = 5 * 60_000;

export async function purgeExpiredFiles(db: Db, adapter: StorageAdapter, now = new Date()) {
  await db.transaction(async (tx) => {
    // Keep one purger across replicas even if the outer Redis lease expires during storage I/O.
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(832281, 3) as acquired`,
    );
    if (!lock?.acquired) return;
    const batch = await tx
      .select({ id: files.id, key: files.storageKey, kind: files.kind, runId: files.runId })
      .from(files)
      .where(
        and(
          lte(files.expiresAt, now),
          or(isNull(files.purgeRetryAt), lte(files.purgeRetryAt, now)),
        ),
      )
      .orderBy(asc(files.expiresAt), asc(files.id))
      .limit(16)
      .for("update", { skipLocked: true });
    const outcomes = await Promise.all(
      batch.map(async ({ id, key, kind, runId }) => {
        try {
          await adapter.delete(key);
          return { id, deleted: true, kind, runId };
        } catch (error) {
          log("error", "expired_file_delete_failed", { file_id: id, ...safeError(error) });
          return { id, deleted: false };
        }
      }),
    );
    const deleted = outcomes.filter((row) => row.deleted).map((row) => row.id);
    const failed = outcomes.filter((row) => !row.deleted).map((row) => row.id);
    // Both adapters support idempotent deletes, including after a crash before the DB commit.
    if (deleted.length) {
      await tx.delete(files).where(inArray(files.id, deleted));
      await detachExpiredPreviewAssets(
        tx,
        outcomes.flatMap((row) =>
          row.deleted && row.kind === "preview_asset" && row.runId
            ? [{ id: row.id, runId: row.runId }]
            : [],
        ),
      );
    }
    if (failed.length)
      await tx
        .update(files)
        .set({ purgeRetryAt: new Date(now.getTime() + retryDelayMs) })
        .where(inArray(files.id, failed));
  });
}

export async function purgeAccountFiles(db: Db, adapter: StorageAdapter, now = new Date()) {
  await db.transaction(async (tx) => {
    const batch = await tx
      .select()
      .from(accountFileDeletions)
      .where(lte(accountFileDeletions.retryAt, now))
      .orderBy(asc(accountFileDeletions.retryAt))
      .limit(16)
      .for("update", { skipLocked: true });
    const results = await Promise.allSettled(
      batch.map(({ storageKey }) => adapter.delete(storageKey)),
    );
    for (const [index, { storageKey }] of batch.entries()) {
      const key = eq(accountFileDeletions.storageKey, storageKey);
      if (results[index]?.status === "fulfilled") await tx.delete(accountFileDeletions).where(key);
      else {
        log("error", "deleted_account_file_cleanup_failed");
        await tx
          .update(accountFileDeletions)
          .set({ retryAt: new Date(now.getTime() + retryDelayMs) })
          .where(key);
      }
    }
  });
}
