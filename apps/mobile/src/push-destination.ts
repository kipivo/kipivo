import { id } from "@kipivo/protocol";
import {
  approvalPushData,
  budgetPushData,
  routineReportPushData,
  runPushData,
} from "@kipivo/protocol";

export function pushDestination(data: unknown) {
  if (data && typeof data === "object" && "type" in data) {
    if (
      data.type === "usage_budget" &&
      "workspaceId" in data &&
      id.safeParse(data.workspaceId).success
    ) {
      return {
        pathname: "/settings/usage" as const,
        params: { workspaceId: String(data.workspaceId) },
      };
    }
    if (data.type === "routine_report" || data.type === "budget_limit") {
      const schema = data.type === "routine_report" ? routineReportPushData : budgetPushData;
      const report = schema.safeParse(data);
      if (!report.success) return;
      const { workspaceId, botId } = report.data;
      return { pathname: "/bots/[botId]" as const, params: { workspaceId, botId } };
    }
    const approval = approvalPushData.safeParse(data);
    if (!approval.success) return;
    const { workspaceId, botId, approvalId } = approval.data;
    return botId
      ? { pathname: "/bots/[botId]" as const, params: { workspaceId, botId, approvalId } }
      : { pathname: "/approvals/[approvalId]" as const, params: { workspaceId, approvalId } };
  }
  const run = runPushData.safeParse(data);
  if (run.success) {
    const { task_id: taskId, run_id: runId } = run.data;
    const workspaceId =
      data && typeof data === "object" && "workspace_id" in data
        ? id.safeParse(data.workspace_id).data
        : undefined;
    const view =
      data !== null && typeof data === "object" && "view" in data && data.view === "diff"
        ? ("diff" as const)
        : undefined;
    return {
      pathname: "/runs/[runId]" as const,
      params: {
        taskId,
        runId,
        ...(workspaceId && { workspaceId }),
        ...(view && { view }),
      },
    };
  }
}

export type PushDestination = NonNullable<ReturnType<typeof pushDestination>>;
