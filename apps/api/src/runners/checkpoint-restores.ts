import { isTerminal, type RunnerMessage } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, inArray, or } from "drizzle-orm";
import { ownedRun } from "../access";
import { addBotMessage } from "../bots/bots";
import type { Db, Tx } from "@kipivo/db/factory";
import { runners, runs, tasks } from "@kipivo/db/schema";

function checkpointConflict(code: "checkpoint_invalid" | "checkpoint_failed"): never {
  throw new ORPCError(code === "checkpoint_invalid" ? "CHECKPOINT_INVALID" : "CHECKPOINT_FAILED", {
    status: 409,
    data: { code },
  });
}

export function requestCheckpointRestore(db: Db, userId: string, runId: string) {
  return db.transaction(async (tx) => {
    const source = await ownedRun(tx, userId, runId);
    if (!source.run.runnerId || !source.run.checkpointSha || !isTerminal(source.run.status))
      checkpointConflict("checkpoint_invalid");
    // The gateway claims runs while holding the runner lock. Match its lock order.
    const [runner] = await tx
      .select({ capabilities: runners.capabilities })
      .from(runners)
      .where(eq(runners.id, source.run.runnerId))
      .for("update");
    const { run, project } = await ownedRun(tx, userId, runId, true, "maintainer");
    if (run.checkpointRestoreStatus === "pending" || run.checkpointRestoreStatus === "restored")
      return { run, workspaceId: project.workspaceId };
    if (!runner?.capabilities?.checkpoints) checkpointConflict("checkpoint_failed");
    const [active] = await tx
      .select({ id: runs.id })
      .from(runs)
      .innerJoin(tasks, eq(tasks.id, runs.taskId))
      .where(
        and(
          or(eq(tasks.projectId, project.id), run.botId ? eq(runs.botId, run.botId) : undefined),
          inArray(runs.status, ["dispatching", "running", "merging"]),
        ),
      )
      .limit(1);
    if (active) checkpointConflict("checkpoint_failed");
    const [updated] = await tx
      .update(runs)
      .set({
        checkpointRestoreStatus: "pending",
        dispatchDeadline: new Date(Date.now() + 10 * 60_000),
        checkpointRestoreBranch: null,
        checkpointRestoreError: null,
      })
      .where(eq(runs.id, run.id))
      .returning();
    if (!updated) throw new ORPCError("CONFLICT");
    return { run: updated, workspaceId: project.workspaceId };
  });
}

export async function finishCheckpointRestore(
  tx: Tx,
  run: typeof runs.$inferSelect,
  projectId: string,
  message: Extract<RunnerMessage, { type: "checkpoint.restored" | "checkpoint.failed" }>,
) {
  if (run.checkpointRestoreStatus !== "pending" || !run.checkpointSha) return false;
  if (
    message.type === "checkpoint.restored" &&
    (message.restored_sha !== run.checkpointSha ||
      message.branch !== `kipivo/restore/${run.id}-${run.checkpointSha.slice(0, 12)}`)
  )
    return false;
  const [updated] = await tx
    .update(runs)
    .set(
      message.type === "checkpoint.restored"
        ? {
            checkpointRestoreStatus: "restored",
            checkpointRestoreBranch: message.branch,
            dispatchDeadline: null,
          }
        : {
            checkpointRestoreStatus: "failed",
            checkpointRestoreError: message.error_code,
            dispatchDeadline: null,
          },
    )
    .where(and(eq(runs.id, run.id), eq(runs.checkpointRestoreStatus, "pending")))
    .returning();
  if (!updated) return false;
  if (message.type === "checkpoint.restored" && run.botId) {
    await addBotMessage(tx, {
      botId: run.botId,
      runId: run.id,
      projectId,
      role: "system",
      kind: "checkpoint_restore",
      content: JSON.stringify({ branch: message.branch, sha: message.restored_sha }),
    });
  }
  return true;
}
