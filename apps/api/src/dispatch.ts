import { type ServerMessage } from "@kipivo/protocol";
import { and, asc, eq, exists, inArray, notInArray, isNull, lt, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "./db";
import { bindings, projects, runners, runs, tasks } from "./db/schema";
import { lockRunner, tokenActive } from "./runner-messages";
import type { NotifyRun } from "./push";
import { runTransaction, transitionRun } from "./runs";

const lostStates = ["running", "cancelling", "merging"] as const;
const occupied = ["dispatching", "running"] as const;
const occupancy = (runnerId: string) =>
  and(eq(runs.runnerId, runnerId), inArray(runs.status, occupied));

export async function closeRunner(tx: Tx, runner: typeof runners.$inferSelect, now: Date) {
  await tx
    .update(runners)
    .set({ connectionId: null, disconnectedAt: now, lastSeenAt: now })
    .where(eq(runners.id, runner.id));
  const dropped = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.runnerId, runner.id), eq(runs.status, "dispatching")))
    .for("update");
  const ids: string[] = [];
  for (const { id } of dropped) {
    if (
      await transitionRun(tx, id, "dispatching", "queued", {
        runnerId: null,
        dispatchDeadline: null,
      })
    )
      ids.push(id);
  }
  return ids;
}

export function expireLostRuns(db: Db, cutoff: Date, notify: NotifyRun) {
  return runTransaction(db, notify, async (tx, collect) => {
    const lost = await tx
      .select()
      .from(runners)
      .where(
        and(
          isNull(runners.connectionId),
          lte(runners.disconnectedAt, cutoff),
          exists(
            tx
              .select({ id: runs.id })
              .from(runs)
              .where(and(eq(runs.runnerId, runners.id), inArray(runs.status, lostStates))),
          ),
        ),
      )
      .orderBy(asc(runners.id))
      .for("update", { skipLocked: true });
    const changed: { runId: string; workspaceId: string }[] = [];
    for (const runner of lost) {
      const activeRuns = await tx
        .select()
        .from(runs)
        .where(and(eq(runs.runnerId, runner.id), inArray(runs.status, lostStates)))
        .for("update");
      for (const run of activeRuns) {
        const to =
          run.status === "running"
            ? "failed"
            : run.status === "cancelling"
              ? "cancelled"
              : "awaiting_review";
        if (
          await transitionRun(
            tx,
            run.id,
            run.status,
            to,
            {
              errorCode: to === "cancelled" ? null : "runner_lost",
            },
            collect,
          )
        ) {
          changed.push({ runId: run.id, workspaceId: runner.workspaceId });
        }
      }
    }
    return changed;
  });
}

export async function nextCommands(
  db: Db,
  runnerId: string,
  connectionId: string,
  now: Date,
  dispatchTimeoutMs: number,
) {
  return db.transaction(async (tx) => {
    const runner = await lockRunner(tx, runnerId);
    if (
      runner?.connectionId !== connectionId ||
      !runner.capabilities ||
      !(await tokenActive(tx, runner.id))
    )
      return;
    const changed = new Set<string>();
    const commands: Extract<ServerMessage, { run_id: string }>[] = [];

    const deadlines = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.runnerId, runner.id),
          eq(runs.status, "dispatching"),
          lt(runs.dispatchDeadline, now),
        ),
      )
      .for("update");
    for (const { id } of deadlines) {
      if (
        await transitionRun(tx, id, "dispatching", "queued", {
          runnerId: null,
          dispatchDeadline: null,
        })
      )
        changed.add(id);
    }

    const pending = await tx
      .select({
        run: runs,
        task: tasks,
        project: projects,
        parentHead: sql<string | null>`(
      select parent.head_sha from runs as parent where parent.id = ${runs.parentRunId}
    )`,
      })
      .from(runs)
      .innerJoin(tasks, eq(tasks.id, runs.taskId))
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(
        and(
          eq(runs.runnerId, runner.id),
          inArray(runs.status, ["dispatching", "cancelling", "merging"]),
        ),
      )
      .orderBy(asc(runs.createdAt), asc(runs.id))
      .for("update", { of: runs });
    for (const row of pending) {
      if (row.run.status === "dispatching") commands.push(startMessage(row));
      if (row.run.status === "cancelling")
        commands.push({ type: "run.cancel", run_id: row.run.id });
      if (row.run.status === "merging" && row.run.headSha)
        commands.push({ type: "run.merge", run_id: row.run.id, head_sha: row.run.headSha });
    }

    const [rowCount] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(runs)
      .where(occupancy(runner.id));
    const free = runner.capabilities.max_concurrency - (rowCount?.count ?? 0);
    if (free > 0 && runner.capabilities.executors.length > 0) {
      const queue = await tx
        .select({
          run: runs,
          task: tasks,
          project: projects,
          parentHead: sql<string | null>`(
        select parent.head_sha from runs as parent where parent.id = ${runs.parentRunId}
      )`,
        })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .innerJoin(
          bindings,
          and(eq(bindings.projectId, projects.id), eq(bindings.runnerId, runner.id)),
        )
        .where(
          and(
            eq(runs.status, "queued"),
            eq(projects.workspaceId, runner.workspaceId),
            inArray(runs.executor, runner.capabilities.executors),
            changed.size ? notInArray(runs.id, [...changed]) : undefined,
          ),
        )
        .orderBy(asc(runs.createdAt), asc(runs.id))
        .limit(free)
        .for("update", { of: runs, skipLocked: true });
      for (const row of queue) {
        const claimed = await transitionRun(tx, row.run.id, "queued", "dispatching", {
          runnerId: runner.id,
          dispatchDeadline: new Date(now.getTime() + dispatchTimeoutMs),
        });
        if (!claimed) continue;
        changed.add(claimed.id);
        commands.push(startMessage(row));
      }
    }
    return { commands, changed, workspaceId: runner.workspaceId };
  });
}

function startMessage({
  run,
  task,
  project,
  parentHead,
}: {
  run: typeof runs.$inferSelect;
  task: typeof tasks.$inferSelect;
  project: typeof projects.$inferSelect;
  parentHead: string | null;
}): Extract<ServerMessage, { type: "run.start" }> {
  return {
    type: "run.start",
    run_id: run.id,
    project_id: project.id,
    prompt: task.prompt,
    executor: run.executor,
    base_ref: project.defaultBranch,
    ...(run.feedback ? { feedback: run.feedback } : {}),
    ...(run.model ? { model: run.model } : {}),
    ...(parentHead ? { parent_head_sha: parentHead } : {}),
  };
}
