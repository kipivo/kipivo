import type { Db } from "@kipivo/db/factory";
import { approvals, projects, pushTokens, runs, tasks, workspaces } from "@kipivo/db/schema";
import {
  approvalNotificationBody,
  approvalNotificationTerminal,
  inboxApproval,
  inboxRunCompleted,
  inboxRunFailed,
  runCompletionNotification,
} from "@kipivo/i18n/messages";
import type { approvalPushData, RpcInput, runProgressData } from "@kipivo/protocol";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { log } from "./observability";
import {
  consoleBase,
  createExpoPush,
  deviceFields,
  noticeDelivery,
  type Device,
  type PushOptions,
} from "./push-delivery";

export { createBudgetPush, createRoutineReportPush, createThresholdPush } from "./push-reports";

export type PushRun = {
  id: string;
  taskId: string;
  status: "awaiting_review" | "failed" | "completed";
};
export type NotifyRun = (run: PushRun) => void;

export async function registerPushToken(
  db: Db,
  userId: string,
  { token, platform, locale, runProgress }: RpcInput["pushTokens"]["register"],
) {
  const progress = platform === "android" && runProgress === true;
  await db
    .insert(pushTokens)
    .values({ userId, token, platform, locale, runProgress: progress })
    .onConflictDoUpdate({
      target: pushTokens.token,
      set: { userId, platform, locale, runProgress: progress },
    });
}

export async function unregisterPushToken(db: Db, userId: string, token: string) {
  await db
    .delete(pushTokens)
    .where(and(eq(pushTokens.userId, userId), eq(pushTokens.token, token)));
}

export type PushApproval = Omit<z.infer<typeof approvalPushData>, "type">;
export type NotifyApproval = (approval: PushApproval) => void;

export function createRunProgressPush(db: Db, options: PushOptions = {}) {
  const push = createExpoPush(db, options);
  return async (runId: string) => {
    const relevant = await db
      .select({
        ...deviceFields,
        taskId: runs.taskId,
        workspaceId: projects.workspaceId,
      })
      .from(runs)
      .innerJoin(tasks, eq(runs.taskId, tasks.id))
      .innerJoin(projects, eq(tasks.projectId, projects.id))
      .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id))
      .innerJoin(pushTokens, eq(workspaces.ownerId, pushTokens.userId))
      .where(
        and(
          eq(runs.id, runId),
          eq(pushTokens.platform, "android"),
          eq(pushTokens.runProgress, true),
        ),
      );
    const first = relevant[0];
    if (!first) return;
    const data: z.infer<typeof runProgressData> = {
      type: "run_progress",
      runId,
      taskId: first.taskId,
      workspaceId: first.workspaceId,
    };
    await push(
      relevant,
      "",
      data,
      (code) => options.warn?.({ event: "expo_progress_failed", runId, code }),
      undefined,
      true,
    );
  };
}

export function createRunPush(db: Db, options: PushOptions = {}) {
  const push = createExpoPush(db, options);
  const warn =
    options.warn ??
    ((fields) =>
      log("warn", fields.event, {
        code: fields.code,
        run_id: "runId" in fields ? fields.runId : null,
        ...("approvalId" in fields ? { approval_id: fields.approvalId } : {}),
        ...("botId" in fields ? { bot_id: fields.botId } : {}),
      }));
  return async (run: PushRun) => {
    const failure = (code: string | number) =>
      warn({ event: "expo_push_failed", runId: run.id, code });
    try {
      const [context] = await db
        .select({ workspaceId: projects.workspaceId, projectId: projects.id })
        .from(tasks)
        .innerJoin(projects, eq(tasks.projectId, projects.id))
        .where(eq(tasks.id, run.taskId));
      if (!context) return;
      const kind =
        run.status === "completed"
          ? "run_completed"
          : run.status === "failed"
            ? "run_failed"
            : "approval_pending";
      const title = (
        kind === "run_completed"
          ? inboxRunCompleted
          : kind === "run_failed"
            ? inboxRunFailed
            : inboxApproval
      )({}, { locale: "en" });
      if (
        !(await noticeDelivery(
          db,
          options,
          {
            workspaceId: context.workspaceId,
            eventKey: "run:" + run.id + ":" + run.status,
            kind,
            title,
            body: "",
            targetPath:
              consoleBase(context.workspaceId) +
              "/projects/" +
              context.projectId +
              "/tasks/" +
              run.taskId +
              "/runs/" +
              run.id,
          },
          { urgent: run.status !== "completed" },
        ))
      )
        return;
      const devices = await db
        .select(deviceFields)
        .from(tasks)
        .innerJoin(projects, eq(tasks.projectId, projects.id))
        .innerJoin(workspaces, eq(projects.workspaceId, workspaces.id))
        .innerJoin(pushTokens, eq(workspaces.ownerId, pushTokens.userId))
        .where(eq(tasks.id, run.taskId));
      const body =
        run.status === "completed"
          ? (locale: Device["locale"]) => runCompletionNotification({}, { locale })
          : run.status === "awaiting_review"
            ? "A run is ready for review."
            : "A run failed.";
      await push(devices, body, { task_id: run.taskId, run_id: run.id }, failure);
    } catch {
      failure("device_lookup_error");
    }
  };
}

function createBotApprovalPush(
  db: Db,
  options: PushOptions,
  body: string | ((locale: Device["locale"]) => string),
  kind: "approval_pending" | "human_takeover",
) {
  const push = createExpoPush(db, options);
  const warn =
    options.warn ??
    ((fields) =>
      log("warn", fields.event, {
        code: fields.code,
        run_id: "runId" in fields ? fields.runId : null,
        ...("approvalId" in fields ? { approval_id: fields.approvalId } : {}),
        ...("botId" in fields ? { bot_id: fields.botId } : {}),
      }));
  return async (approval: PushApproval) => {
    const failure = (code: string | number) =>
      warn({ event: "expo_approval_push_failed", approvalId: approval.approvalId, code });
    try {
      const title = inboxApproval({}, { locale: "en" });
      if (
        !(await noticeDelivery(
          db,
          options,
          {
            workspaceId: approval.workspaceId,
            eventKey: "approval:" + approval.approvalId,
            kind: "approval_pending",
            title,
            body: "",
            targetPath:
              consoleBase(approval.workspaceId) +
              (approval.botId ? "/bots/" + approval.botId : "/activity"),
          },
          { urgent: true, kind },
        ))
      )
        return;
      const devices = await db
        .select(deviceFields)
        .from(workspaces)
        .innerJoin(pushTokens, eq(workspaces.ownerId, pushTokens.userId))
        .where(eq(workspaces.id, approval.workspaceId));
      const [card] = await db.select().from(approvals).where(eq(approvals.id, approval.approvalId));
      const actionable =
        card?.status === "pending" &&
        card.kind !== "human_takeover" &&
        card.kind !== "agent_question" &&
        (card.kind !== "plan_review" || card.source === "terminal_hook") &&
        !card.payload.requiresTruncationConfirmation &&
        !card.payload.patchTruncated;
      const notice =
        card?.source === "terminal_hook"
          ? (locale: Device["locale"]) => approvalNotificationTerminal({}, { locale })
          : body;
      await push(devices, notice, { type: "approval.requested", ...approval }, failure, {
        actionable,
      });
    } catch {
      failure("device_lookup_error");
    }
  };
}

export function createApprovalPush(db: Db, options: PushOptions = {}) {
  return createBotApprovalPush(
    db,
    options,
    (locale) => approvalNotificationBody({}, { locale }),
    "approval_pending",
  );
}

export function createTakeoverPush(db: Db, options: PushOptions = {}) {
  return createBotApprovalPush(
    db,
    options,
    "A Bot needs you to take over its browser.",
    "human_takeover",
  );
}
