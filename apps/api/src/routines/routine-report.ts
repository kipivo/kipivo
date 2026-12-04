import type { routineReportPushData } from "@kipivo/protocol";
import type { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { artifacts, bots, messages, projects, routines, runs, tasks } from "@kipivo/db/schema";

type Run = typeof runs.$inferSelect;
export const quietRoutineMarker = "[KIPIVO_NO_CHANGE]";
export function stripQuietRoutineMarker(summary: string) {
  return summary.startsWith(quietRoutineMarker + "\n")
    ? summary.slice(quietRoutineMarker.length).trimStart()
    : summary;
}

async function isQuietResult(tx: Tx, run: Run) {
  if (
    !run.routineId ||
    run.status !== "completed" ||
    !run.summary?.startsWith(quietRoutineMarker + "\n")
  )
    return false;
  const [routine] = await tx
    .select({ enabled: routines.onlyNotifyOnChange })
    .from(routines)
    .where(eq(routines.id, run.routineId));
  if (!routine?.enabled) return false;
  const evidence = await tx
    .select({ kind: artifacts.kind, content: artifacts.content, truncated: artifacts.truncated })
    .from(artifacts)
    .where(eq(artifacts.runId, run.id));
  const diff = evidence.find(({ kind }) => kind === "diff");
  const checks = evidence.find(({ kind }) => kind === "checks");
  if (!diff || diff.truncated || diff.content.trim() || !checks || checks.truncated) return false;
  try {
    const parsed: unknown = JSON.parse(checks.content);
    return Array.isArray(parsed) && parsed.every((check) => check && check.ok === true);
  } catch {
    return false;
  }
}
export type RoutineReportNotice = Omit<z.infer<typeof routineReportPushData>, "type"> & {
  summaryDigestSource?: string;
  silent?: boolean;
  urgent?: boolean;
};
export type NotifyRoutineReport = (report: RoutineReportNotice) => void;

export async function isAlongsideRoutineRun(tx: Tx, run: Run) {
  if (!run.routineId || !run.botId || !run.messageId || run.dispatchSource !== "routine")
    return false;
  // The source message records the mode selected at dispatch. Edits to the Routine
  // must not change where results from a previously scheduled occurrence are delivered.
  const [source] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.id, run.messageId),
        eq(messages.botId, run.botId),
        eq(messages.kind, "run_card"),
      ),
    );
  return !!source;
}

export async function persistRoutineReport(tx: Tx, run: Run) {
  if (!run.routineId || !run.botId) return;
  const alongside = await isAlongsideRoutineRun(tx, run);
  if (!alongside && !(await isQuietResult(tx, run))) return;
  const [scope] = await tx
    .select({ workspaceId: routines.workspaceId, projectId: projects.id, name: routines.name })
    .from(routines)
    .innerJoin(bots, and(eq(bots.id, routines.botId), eq(bots.workspaceId, routines.workspaceId)))
    .innerJoin(projects, eq(projects.workspaceId, routines.workspaceId))
    .innerJoin(tasks, eq(tasks.projectId, projects.id))
    .where(
      and(
        eq(routines.id, run.routineId),
        eq(routines.botId, run.botId),
        eq(tasks.id, run.taskId),
        isNull(bots.deletedAt),
      ),
    );
  if (!scope) return;
  const statuses = {
    merged: "completed",
    completed: "completed",
    rejected: "was not approved",
    failed: "failed",
    cancelled: "was cancelled",
  } as const;
  const status = statuses[run.status as keyof typeof statuses];
  if (!status) return;
  const summary = run.summary && stripQuietRoutineMarker(run.summary.trim());
  const header = `Routine “${scope.name}” ${status}.`;
  const content = summary
    ? `${header}\n\n${Array.from(summary).slice(0, 15_000).join("")}`
    : header;
  const [message] = await tx
    .insert(messages)
    .values({
      botId: run.botId,
      runId: run.id,
      projectId: scope.projectId,
      role: "assistant",
      kind: "routine_report",
      content,
    })
    .returning({ id: messages.id });
  if (!message) throw new Error("Routine report creation did not return a row");
  return {
    workspaceId: scope.workspaceId,
    botId: run.botId,
    routineId: run.routineId,
    runId: run.id,
    messageId: message.id,
    summaryDigestSource: content,
    urgent: run.status === "failed",
  } satisfies RoutineReportNotice;
}

export async function routineReportNotice(tx: Tx, run: Run, workspaceId: string) {
  if (!run.routineId || !run.botId || (await isQuietResult(tx, run))) return;
  const [message] = await tx
    .select({ id: messages.id, content: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.runId, run.id),
        eq(messages.botId, run.botId),
        eq(messages.kind, "routine_report"),
      ),
    );
  if (message)
    return {
      workspaceId,
      botId: run.botId,
      routineId: run.routineId,
      runId: run.id,
      messageId: message.id,
      summaryDigestSource: message.content,
      urgent: run.status === "failed",
    } satisfies RoutineReportNotice;
}
