import { ORPCError } from "@orpc/server";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import * as schema from "../db/schema";
import { audit, log } from "../observability";
import type { StorageAdapter } from "../storage/adapter";
import { purgeAccountFiles } from "../storage/maintenance";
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
  userId: string,
  password: string | undefined,
  revoke: (id: string) => Promise<unknown>,
  storage?: StorageAdapter,
) {
  const runnerIds = await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.id, userId))
      .for("update");
    if (!owner) throw new ORPCError("UNAUTHORIZED");
    const [credential] = await tx
      .select({ password: schema.account.password })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")))
      .for("update");
    if (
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

    await tx
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.ownerId, userId))
      .for("update");
    const owned = tx
      .select({ id: schema.workspaces.id })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.ownerId, userId));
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
    const attachments = or(
      inArray(schema.files.workspaceId, owned),
      eq(schema.files.uploaderId, userId),
    );
    await tx.insert(schema.accountFileDeletions).select(
      tx
        .select({ storageKey: schema.files.storageKey, retryAt: sql<Date>`now()`.as("retry_at") })
        .from(schema.files)
        .where(attachments),
    );
    await tx.delete(schema.files).where(attachments);
    await tx
      .delete(schema.usageLedger)
      .where(
        or(inArray(schema.usageLedger.workspaceId, owned), eq(schema.usageLedger.userId, userId)),
      );
    await tx.delete(schema.cloudTurns).where(inArray(schema.cloudTurns.workspaceId, owned));
    await tx
      .delete(schema.memorySuggestions)
      .where(inArray(schema.memorySuggestions.workspaceId, owned));
    await tx
      .delete(schema.runReviewComments)
      .where(
        or(
          inArray(schema.runReviewComments.runId, runs),
          eq(schema.runReviewComments.authorUserId, userId),
        ),
      );
    await tx.delete(schema.events).where(inArray(schema.events.runId, runs));
    await tx.delete(schema.artifacts).where(inArray(schema.artifacts.runId, runs));
    await tx.delete(schema.approvals).where(inArray(schema.approvals.workspaceId, owned));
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
    await tx.delete(schema.workspaces).where(eq(schema.workspaces.ownerId, userId));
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
  await Promise.all(
    runnerIds.map((id) => revoke(id).catch(() => log("error", "deleted_runner_disconnect_failed"))),
  );
  if (storage)
    await purgeAccountFiles(db, storage).catch(() =>
      log("error", "deleted_account_file_cleanup_failed"),
    );
}
