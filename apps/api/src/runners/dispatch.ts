import { supportsRunFlow, type ServerMessage } from "@kipivo/protocol";
import { and, asc, eq, inArray, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import { openMergeApproval } from "../bots/bot-approvals";
import type { Db } from "@kipivo/db/factory";
import {
  approvals,
  bindings,
  bots,
  projects,
  runners,
  runs,
  sandboxComputers,
  tasks,
} from "@kipivo/db/schema";
import { lockRunner, tokenActive } from "./runner-messages";
import { transitionRun } from "../runs";

type RunnerCommand = Extract<
  ServerMessage,
  { type: "run.start" | "run.cancel" | "run.merge" | "run.restore_checkpoint" }
>;

type DispatchState = {
  status: typeof runs.$inferSelect.status;
  headSha: string | null;
  mergeStrategy: typeof runs.$inferSelect.mergeStrategy;
  deadline: Date | null;
  checkpointSha?: string | null;
  checkpointRestoreStatus?: typeof runs.$inferSelect.checkpointRestoreStatus;
};

export function commandStillPending(command: RunnerCommand, run?: DispatchState) {
  if (!run) return false;
  if (command.type === "run.start")
    return run.status === "dispatching" && !!run.deadline && run.deadline.getTime() > Date.now();
  if (command.type === "run.cancel") return run.status === "cancelling";
  if (command.type === "run.restore_checkpoint")
    return (
      run.checkpointRestoreStatus === "pending" &&
      run.checkpointSha === command.target_sha &&
      !!run.deadline &&
      run.deadline.getTime() > Date.now()
    );
  return (
    run.status === "merging" &&
    run.headSha === command.head_sha &&
    run.mergeStrategy === (command.strategy ?? "squash")
  );
}

function requiredLabelsMatch(labels: string[]) {
  const available = sql`array[${sql.join(
    labels.map((label) => sql`${label}`),
    sql`, `,
  )}]::text[]`;
  return sql`(
    ${projects.requiredLabels} ||
    ${tasks.requiredLabels} ||
    coalesce((select ${bots.requiredLabels} from ${bots} where ${bots.id} = ${runs.botId}), '{}'::text[])
  ) <@ ${available}`;
}

const occupied = ["dispatching", "running"] as const;
const occupancy = (runnerId: string) =>
  and(eq(runs.runnerId, runnerId), inArray(runs.status, occupied));

export function eligibleRunners(db: Db, projectId: string, executor: string) {
  return db
    .select({ id: runners.id })
    .from(bindings)
    .innerJoin(runners, eq(runners.id, bindings.runnerId))
    .where(
      and(
        eq(bindings.projectId, projectId),
        eq(runners.kind, "local"),
        isNotNull(runners.connectionId),
        sql`${runners.capabilities}->'executors' ? ${executor}`,
      ),
    );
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
    const commands: RunnerCommand[] = [];
    const restoreDeadlines = new Map<string, number>();

    const pending = await tx
      .select({
        run: runs,
        task: tasks,
        project: projects,
        labelsMatch: sql<boolean>`${requiredLabelsMatch(runner.labels)}`,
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
          or(
            inArray(runs.status, ["dispatching", "cancelling", "merging"]),
            eq(runs.checkpointRestoreStatus, "pending"),
          ),
        ),
      )
      .orderBy(asc(runs.createdAt), asc(runs.id))
      .for("update", { of: runs });
    for (const row of pending) {
      if (
        row.run.status === "dispatching" &&
        row.labelsMatch &&
        (!row.task.fileIds.length || runner.capabilities.attachment_pull) &&
        supportsRunFlow(runner.capabilities, row.run.executor, row.run.flowMode) &&
        (row.run.dispatchSource !== "webhook" ||
          runner.capabilities.webhook_isolation?.includes(row.run.executor)) &&
        (!row.run.profile ||
          runner.capabilities.executor_profiles?.[row.run.executor]?.includes(row.run.profile))
      )
        commands.push(startMessage(row));
      if (row.run.status === "cancelling")
        commands.push({ type: "run.cancel", run_id: row.run.id });
      if (row.run.status === "merging" && row.run.headSha) {
        if (runner.capabilities.merge_strategies || row.run.mergeStrategy === "squash") {
          commands.push({
            type: "run.merge",
            run_id: row.run.id,
            head_sha: row.run.headSha,
            ...(runner.capabilities.merge_strategies ? { strategy: row.run.mergeStrategy } : {}),
          });
        } else {
          // A Runner can reconnect with different capabilities after approval.
          const review = await transitionRun(tx, row.run.id, "merging", "awaiting_review", {
            errorCode: "merge_strategy_unsupported",
          });
          if (review) {
            if (review.botId)
              await openMergeApproval(
                tx,
                {
                  run: review,
                  workspaceId: row.project.workspaceId,
                  projectId: row.project.id,
                },
                true,
              );
            changed.add(review.id);
          }
        }
      }
      if (
        row.run.checkpointRestoreStatus === "pending" &&
        row.run.checkpointSha &&
        row.run.dispatchDeadline &&
        row.run.dispatchDeadline > now &&
        runner.capabilities.checkpoints
      ) {
        restoreDeadlines.set(row.run.id, row.run.dispatchDeadline.getTime());
        commands.push({
          type: "run.restore_checkpoint",
          run_id: row.run.id,
          target_sha: row.run.checkpointSha,
        });
      }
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
            requiredLabelsMatch(runner.labels),
            or(
              isNull(runs.parentMessageId),
              notExists(
                tx
                  .select({ id: approvals.id })
                  .from(approvals)
                  .where(
                    and(
                      eq(approvals.runId, runs.id),
                      eq(approvals.kind, "external_action"),
                      isNull(approvals.requestId),
                      sql`${approvals.status} <> 'approved'`,
                    ),
                  ),
              ),
            ),
            eq(projects.workspaceId, runner.workspaceId),
            inArray(runs.executor, runner.capabilities.executors),
            or(
              sql`${runs.dispatchSource} is distinct from 'webhook'`,
              runner.capabilities.webhook_isolation?.length
                ? inArray(runs.executor, runner.capabilities.webhook_isolation)
                : undefined,
            ),
            or(
              isNull(runs.profile),
              ...Object.entries(runner.capabilities.executor_profiles ?? {}).flatMap(
                ([executor, labels]) =>
                  labels.length
                    ? [and(eq(runs.executor, executor), inArray(runs.profile, labels))]
                    : [],
              ),
            ),

            or(
              eq(runs.flowMode, "run"),
              ...(runner.capabilities.interactive_prompts
                ? Object.entries(runner.capabilities.executor_features ?? {}).map(
                    ([executor, features]) =>
                      and(eq(runs.executor, executor), inArray(runs.flowMode, features.flow_modes)),
                  )
                : []),
            ),
            runner.capabilities.attachment_pull
              ? undefined
              : sql`cardinality(${tasks.fileIds}) = 0`,
            runner.kind === "local"
              ? and(
                  isNull(runs.sandboxComputerId),
                  or(isNull(runs.preferredRunnerId), eq(runs.preferredRunnerId, runner.id)),
                )
              : eq(
                  runs.sandboxComputerId,
                  tx
                    .select({ id: sandboxComputers.id })
                    .from(sandboxComputers)
                    .where(eq(sandboxComputers.runnerId, runner.id)),
                ),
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
    return { commands, changed, restoreDeadlines, workspaceId: runner.workspaceId };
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
    ...(project.kind === "git" && project.defaultBranch ? { base_ref: project.defaultBranch } : {}),
    ...(run.feedback ? { feedback: run.feedback } : {}),
    ...(run.model ? { model: run.model } : {}),
    ...(run.flowMode !== "run" ? { flow_mode: run.flowMode } : {}),
    ...(run.profile ? { profile: run.profile } : {}),
    ...(run.dispatchSource === "webhook" ? { webhook_isolation: true as const } : {}),
    ...(project.kind === "git" && parentHead && !run.conflictResolution
      ? { parent_head_sha: parentHead }
      : {}),
    ...(task.fileIds.length ? { attachment_ids: task.fileIds } : {}),
  };
}
