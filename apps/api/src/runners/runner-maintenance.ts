import { and, asc, eq, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { openMergeApproval } from "../bots/bot-approvals";
import type { Db, Tx } from "@kipivo/db/factory";
import { projects, runners, runs, tasks } from "@kipivo/db/schema";
import type { NotifyRun } from "../push";
import { routineReportNotice, type RoutineReportNotice } from "../routines/routine-report";
import type { RunnerLeases } from "./runner-leases";
import { runTransaction, transitionRun } from "../runs";

const lostStates = ["running", "cancelling", "merging"] as const;

export async function closeRunner(tx: Tx, runner: typeof runners.$inferSelect, now: Date) {
  await tx
    .update(runners)
    .set({ connectionId: null, disconnectedAt: now, lastSeenAt: now })
    .where(eq(runners.id, runner.id));
  return requeueDispatches(tx, eq(runs.runnerId, runner.id), false);
}

async function requeueDispatches(tx: Tx, filter: SQL, skipLocked: boolean) {
  const pending = await tx
    .select({
      runId: runs.id,
      workspaceId: projects.workspaceId,
      projectId: projects.id,
      executor: runs.executor,
      sandboxComputerId: runs.sandboxComputerId,
      preferredRunnerId: runs.preferredRunnerId,
    })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(runs.status, "dispatching"), filter))
    .orderBy(asc(runs.id))
    .for("update", skipLocked ? { of: runs, skipLocked: true } : { of: runs });
  const changes: typeof pending = [];
  for (const row of pending) {
    if (
      await transitionRun(tx, row.runId, "dispatching", "queued", {
        runnerId: null,
        dispatchDeadline: null,
      })
    )
      changes.push(row);
  }
  return changes;
}

async function expireLostRuns(tx: Tx, cutoff: Date, notify: NotifyRun) {
  const lost = await tx
    .select({ id: runners.id, workspaceId: runners.workspaceId })
    .from(runners)
    .where(
      and(
        isNull(runners.connectionId),
        lte(runners.disconnectedAt, cutoff),
        inArray(
          runners.id,
          tx
            .selectDistinct({ runnerId: runs.runnerId })
            .from(runs)
            .where(inArray(runs.status, lostStates)),
        ),
      ),
    )
    .orderBy(asc(runners.id))
    .for("update", { skipLocked: true });
  const changed: {
    runId: string;
    workspaceId: string;
    approval?: Awaited<ReturnType<typeof openMergeApproval>>;
    routineReport?: RoutineReportNotice;
  }[] = [];
  for (const runner of lost) {
    const active = await tx
      .select({ id: runs.id, status: runs.status, projectId: tasks.projectId })
      .from(runs)
      .innerJoin(tasks, eq(tasks.id, runs.taskId))
      .where(and(eq(runs.runnerId, runner.id), inArray(runs.status, lostStates)))
      .for("update", { of: runs, skipLocked: true });
    for (const run of active) {
      const to =
        run.status === "running"
          ? "failed"
          : run.status === "cancelling"
            ? "cancelled"
            : "awaiting_review";
      const updated = await transitionRun(
        tx,
        run.id,
        run.status,
        to,
        { errorCode: to === "cancelled" ? null : "runner_lost" },
        notify,
      );
      if (updated) {
        const { workspaceId } = runner;
        const approval =
          to === "awaiting_review" && updated.botId
            ? await openMergeApproval(
                tx,
                { run: updated, workspaceId, projectId: run.projectId },
                true,
              )
            : undefined;
        const routineReport =
          to !== "awaiting_review" || approval?.status === "rejected"
            ? await routineReportNotice(tx, updated, workspaceId)
            : undefined;
        changed.push({ runId: run.id, workspaceId, approval, routineReport });
      }
    }
  }
  return changed;
}

export async function maintainRunners(
  db: Db,
  leases: RunnerLeases,
  lostGraceMs: number,
  notify: NotifyRun,
) {
  const result = await runTransaction(db, notify, async (tx, collect) => {
    // Fence database maintenance even if the Redis lease expires during a stalled transaction.
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(832281, 1) as acquired`,
    );
    if (!lock?.acquired) return;
    if (await leases.needsBootstrap()) {
      const connected = await tx
        .select({ id: runners.id })
        .from(runners)
        .where(isNotNull(runners.connectionId));
      await leases.bootstrap(connected.map(({ id }) => id));
    }
    const due = await leases.due();
    const connected = due.length
      ? await tx
          .select()
          .from(runners)
          .where(inArray(runners.id, due))
          .orderBy(asc(runners.id))
          .for("update")
      : [];
    const now = new Date();
    const disconnected: string[] = [];
    const requeued: Awaited<ReturnType<typeof closeRunner>> = [];
    for (const runner of connected) {
      if (runner.connectionId && (await leases.owner(runner.id)) !== runner.connectionId) {
        requeued.push(...(await closeRunner(tx, runner, now)));
        disconnected.push(runner.workspaceId);
      }
    }
    requeued.push(...(await requeueDispatches(tx, lte(runs.dispatchDeadline, now), true)));
    const lost = await expireLostRuns(tx, new Date(now.getTime() - lostGraceMs), collect);
    const expiredCheckpoints = await tx
      .select({ runId: runs.id, workspaceId: projects.workspaceId })
      .from(runs)
      .innerJoin(tasks, eq(tasks.id, runs.taskId))
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(runs.checkpointRestoreStatus, "pending"), lte(runs.dispatchDeadline, now)))
      .for("update", { of: runs, skipLocked: true });
    for (const { runId } of expiredCheckpoints)
      await tx
        .update(runs)
        .set({
          checkpointRestoreStatus: "failed",
          checkpointRestoreError: "checkpoint_failed",
          dispatchDeadline: null,
        })
        .where(and(eq(runs.id, runId), eq(runs.checkpointRestoreStatus, "pending")));
    return { due, disconnected, requeued, lost, expiredCheckpoints };
  });
  if (result) await Promise.all(result.due.map((id) => leases.reconcile(id)));
  return result;
}
