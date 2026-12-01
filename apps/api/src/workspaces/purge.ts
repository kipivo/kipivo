import { and, eq, isNull, inArray, or, sql } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import * as schema from "@kipivo/db/schema";
import { log } from "../observability";
import type { StorageAdapter } from "../storage/adapter";
import { detachFileReferences } from "../storage/library";
import { purgeAccountFiles } from "../storage/maintenance";

export async function deleteWorkspaceData(tx: Tx, owned: string[], userId?: string) {
  const bots = tx
    .select({ id: schema.bots.id })
    .from(schema.bots)
    .where(inArray(schema.bots.workspaceId, owned));
  const projects = tx
    .select({ id: schema.projects.id })
    .from(schema.projects)
    .where(inArray(schema.projects.workspaceId, owned));
  const tasks = tx
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(inArray(schema.tasks.projectId, projects));
  const runs = tx
    .select({ id: schema.runs.id })
    .from(schema.runs)
    .where(inArray(schema.runs.taskId, tasks));
  const runners = await tx
    .select({ id: schema.runners.id })
    .from(schema.runners)
    .where(inArray(schema.runners.workspaceId, owned));

  // Break the nullable reverse links before deleting the owning records.
  await tx
    .update(schema.messages)
    .set({ runId: null, approvalId: null })
    .where(inArray(schema.messages.botId, bots));
  await tx
    .update(schema.bots)
    .set({ sandboxComputerId: null })
    .where(inArray(schema.bots.workspaceId, owned));
  const attachments = inArray(schema.files.workspaceId, owned);
  await tx.insert(schema.accountFileDeletions).select(
    tx
      .select({ storageKey: schema.files.storageKey, retryAt: sql<Date>`now()`.as("retry_at") })
      .from(schema.files)
      .where(attachments),
  );
  const deletedFiles = await tx
    .delete(schema.files)
    .where(attachments)
    .returning({ id: schema.files.id, kind: schema.files.kind, runId: schema.files.runId });
  await detachFileReferences(tx, deletedFiles);
  if (userId) {
    // A metered guest can outlive the original owner's membership and account.
    await tx
      .update(schema.usageLedger)
      .set({
        userId: sql`(select owner_id from workspaces where id = ${schema.usageLedger.workspaceId})`,
      })
      .where(
        and(
          eq(schema.usageLedger.userId, userId),
          isNull(schema.usageLedger.settledAt),
          sql`${schema.usageLedger.sandboxSeconds} > 0`,
          sql`exists (select 1 from workspaces where id = ${schema.usageLedger.workspaceId} and owner_id <> ${userId})`,
        ),
      );
  }
  await tx
    .delete(schema.usageLedger)
    .where(
      or(
        inArray(schema.usageLedger.workspaceId, owned),
        userId ? eq(schema.usageLedger.userId, userId) : undefined,
      ),
    );
  await tx.delete(schema.cloudTurns).where(inArray(schema.cloudTurns.workspaceId, owned));
  await tx
    .delete(schema.memorySuggestions)
    .where(inArray(schema.memorySuggestions.workspaceId, owned));
  await tx.delete(schema.runReviewComments).where(inArray(schema.runReviewComments.runId, runs));
  await tx.delete(schema.events).where(inArray(schema.events.runId, runs));
  await tx.delete(schema.artifacts).where(inArray(schema.artifacts.runId, runs));
  await tx.delete(schema.approvals).where(inArray(schema.approvals.workspaceId, owned));
  if (userId)
    await tx
      .update(schema.approvals)
      .set({ decidedBy: null })
      .where(eq(schema.approvals.decidedBy, userId));
  await tx.delete(schema.runs).where(inArray(schema.runs.taskId, tasks));
  await tx.delete(schema.messages).where(inArray(schema.messages.botId, bots));
  await tx.delete(schema.routines).where(inArray(schema.routines.workspaceId, owned));
  await tx.delete(schema.memories).where(inArray(schema.memories.workspaceId, owned));
  await tx.delete(schema.skills).where(inArray(schema.skills.workspaceId, owned));
  await tx.delete(schema.approvalRules).where(inArray(schema.approvalRules.workspaceId, owned));
  await tx
    .insert(schema.sandboxRemovals)
    .select(
      tx
        .select({
          id: schema.sandboxComputers.id,
          runnerId: schema.sandboxComputers.runnerId,
          provider: schema.sandboxComputers.provider,
          retryAt: sql<Date>`now()`.as("retry_at"),
        })
        .from(schema.sandboxComputers)
        .where(
          and(
            inArray(schema.sandboxComputers.workspaceId, owned),
            eq(schema.sandboxComputers.provider, "fly"),
          ),
        ),
    )
    .onConflictDoNothing();
  await tx
    .delete(schema.sandboxComputers)
    .where(inArray(schema.sandboxComputers.workspaceId, owned));
  await tx.delete(schema.bots).where(inArray(schema.bots.workspaceId, owned));
  const runnerIds = runners.map(({ id }) => id);
  if (runnerIds.length) {
    await tx.delete(schema.bindings).where(inArray(schema.bindings.runnerId, runnerIds));
    await tx.delete(schema.runnerTokens).where(inArray(schema.runnerTokens.runnerId, runnerIds));
  }
  await tx.delete(schema.bindings).where(inArray(schema.bindings.projectId, projects));
  await tx.delete(schema.runners).where(inArray(schema.runners.workspaceId, owned));
  await tx.delete(schema.tasks).where(inArray(schema.tasks.projectId, projects));
  await tx.delete(schema.projects).where(inArray(schema.projects.workspaceId, owned));
  await tx.delete(schema.workspaces).where(inArray(schema.workspaces.id, owned));
  return runnerIds;
}

export async function finishWorkspaceDeletion(
  db: Db,
  runnerIds: string[],
  revoke: (id: string) => Promise<unknown>,
  storage?: StorageAdapter,
) {
  await Promise.all(
    runnerIds.map((id) => revoke(id).catch(() => log("error", "deleted_runner_disconnect_failed"))),
  );
  if (storage)
    await purgeAccountFiles(db, storage).catch(() =>
      log("error", "deleted_account_file_cleanup_failed"),
    );
}
