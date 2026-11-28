import { approvalPushData, routineReportPushData, runPushData } from "@kipivo/protocol";

export function pushDestination(data: unknown) {
  if (data && typeof data === "object" && "type" in data) {
    if (data.type === "routine_report") {
      const report = routineReportPushData.safeParse(data);
      if (!report.success) return;
      const { workspaceId, botId } = report.data;
      return { pathname: "/bots/[botId]" as const, params: { workspaceId, botId } };
    }
    const approval = approvalPushData.safeParse(data);
    if (!approval.success) return;
    const { workspaceId, botId, approvalId } = approval.data;
    return { pathname: "/bots/[botId]" as const, params: { workspaceId, botId, approvalId } };
  }
  const run = runPushData.safeParse(data);
  if (run.success) {
    const { task_id: taskId, run_id: runId } = run.data;
    return { pathname: "/runs/[runId]" as const, params: { taskId, runId } };
  }
}

export type PushDestination = NonNullable<ReturnType<typeof pushDestination>>;
