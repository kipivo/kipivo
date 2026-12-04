import { getQuiet, isQuiet, saveNotification } from "./productivity/notifications";
import { evaluateNotificationGate } from "./productivity/notification-gate";
import { log } from "./observability";
import {
  approvalNotificationBody,
  approvalNotificationTerminal,
  budgetNotificationBody,
  inboxApproval,
  inboxBudget,
  inboxRoutine,
  inboxRunCompleted,
  inboxRunFailed,
  runCompletionNotification,
  usageLimit,
  usageWarning,
} from "@kipivo/i18n/messages";
import {
  approvalActionCategory,
  approvalPushChannel,
  runPushChannel,
  type runProgressData,
  type approvalPushData,
  type RpcInput,
} from "@kipivo/protocol";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@kipivo/db/factory";
import {
  approvals,
  notifications,
  projects,
  pushTokens,
  runs,
  tasks,
  workspaces,
} from "@kipivo/db/schema";
import type { RoutineReportNotice } from "./routines/routine-report";

const endpoint = "https://exp.host/--/api/v2/push/send";
const tickets = z.object({
  data: z.array(
    z.discriminatedUnion("status", [
      z.object({ status: z.literal("ok") }),
      z.object({ status: z.literal("error"), details: z.object({ error: z.string() }).optional() }),
    ]),
  ),
});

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

interface PushOptions {
  redis?: Parameters<typeof evaluateNotificationGate>[0]["redis"];
  database?: string;
  changed?: (workspaceId: string) => Promise<unknown>;
  now?: () => Date;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  accessToken?: string;
  warn?: (
    fields: { event: string; code: string | number } & (
      | { runId: string }
      | { approvalId: string }
      | { botId: string }
    ),
  ) => void;
}

type Device = Pick<
  typeof pushTokens.$inferSelect,
  "id" | "userId" | "token" | "locale" | "platform"
>;
export type PushApproval = Omit<z.infer<typeof approvalPushData>, "type">;
export type NotifyApproval = (approval: PushApproval) => void;

function createExpoPush(db: Db, options: PushOptions) {
  const send = options.fetch ?? fetch;
  return async (
    devices: Device[],
    body: string | ((locale: Device["locale"]) => string),
    data: Record<string, string | null>,
    failure: (code: string | number) => void,
    approval?: { actionable: boolean },
    background = false,
  ) => {
    for (let start = 0; start < devices.length; start += 100) {
      const batch = devices.slice(start, start + 100);
      try {
        const response = await send(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
          },
          signal: AbortSignal.timeout(5_000),
          body: JSON.stringify(
            batch.map(({ token, locale, platform }) => ({
              to: token,
              ...(!background && {
                title: "Kipivo",
                body: typeof body === "function" ? body(locale) : body,
                sound: "default",
                channelId: approval ? approvalPushChannel : runPushChannel,
                ...(approval?.actionable && { categoryId: approvalActionCategory }),
                ...(approval && platform === "android" && { priority: "high" }),
                ...(approval && platform === "ios" && { interruptionLevel: "time-sensitive" }),
              }),
              ...(background && { priority: "high", _contentAvailable: true, ttl: 120 }),
              data,
            })),
          ),
        });
        if (!response.ok) {
          failure(response.status);
          continue;
        }
        const result = tickets.safeParse(await response.json());
        if (!result.success || result.data.data.length !== batch.length) {
          failure("invalid_tickets");
          continue;
        }
        for (const [index, ticket] of result.data.data.entries()) {
          if (ticket.status === "ok") continue;
          const device = batch[index]!;
          if (ticket.details?.error === "DeviceNotRegistered") {
            await db
              .delete(pushTokens)
              .where(and(eq(pushTokens.id, device.id), eq(pushTokens.userId, device.userId)));
          }
          failure(
            ticket.details?.error === "DeviceNotRegistered"
              ? "device_not_registered"
              : "ticket_error",
          );
        }
      } catch {
        failure("delivery_error");
      }
    }
  };
}

const deviceFields = {
  id: pushTokens.id,
  userId: pushTokens.userId,
  token: pushTokens.token,
  locale: pushTokens.locale,
  platform: pushTokens.platform,
};

async function pushAllowed(input: Parameters<typeof evaluateNotificationGate>[0]) {
  const decision = await evaluateNotificationGate(input);
  log("info", "notification_gated", {
    workspace_id: input.workspaceId,
    kind: input.kind,
    disposition: decision.disposition,
    reason: decision.reason,
  });
  return decision.disposition === "deliver_now";
}

async function noticeDelivery(
  db: Db,
  options: PushOptions,
  notice: Parameters<typeof saveNotification>[1],
  gate: {
    urgent?: boolean;
    silent?: boolean;
    kind?: string;
    content?: string;
    dedupeScope?: string;
  } = {},
) {
  const { urgent, silent, kind = notice.kind, ...reference } = gate;
  const { workspaceId } = notice;
  if (silent) return pushAllowed({ kind, workspaceId, silent: true });
  const owner = await saveNotification(db, notice, options.changed);
  if (!owner?.inserted) return false;
  const now = options.now?.() ?? new Date();
  return pushAllowed({
    ...reference,
    workspaceId,
    kind,
    urgent,
    userId: owner.userId,
    quiet: !urgent && isQuiet(await getQuiet(db, owner.userId), now),
    now,
    redis: options.redis,
    database: options.database,
  });
}
const consoleBase = (workspaceId: string) => "/console/workspaces/" + workspaceId;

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

export function createRoutineReportPush(db: Db, options: PushOptions = {}) {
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
  return async (report: RoutineReportNotice) => {
    const { workspaceId, botId, routineId, messageId, runId, summaryDigestSource, silent, urgent } =
      report;
    const failure = (code: string | number) =>
      warn({ event: "expo_routine_push_failed", botId, code });
    try {
      if (
        !(await noticeDelivery(
          db,
          options,
          {
            workspaceId,
            eventKey: "routine:" + messageId,
            kind: "routine_report",
            title: inboxRoutine({}, { locale: "en" }),
            body: "",
            targetPath: consoleBase(workspaceId) + "/bots/" + botId + "#message-" + messageId,
          },
          {
            content: summaryDigestSource,
            dedupeScope: `${workspaceId}:routine:${routineId}`,
            silent,
            urgent,
            kind: urgent ? "run_failed" : "routine_report",
          },
        ))
      )
        return;
      const devices = await db
        .select(deviceFields)
        .from(workspaces)
        .innerJoin(pushTokens, eq(workspaces.ownerId, pushTokens.userId))
        .where(eq(workspaces.id, workspaceId));
      await push(
        devices,
        "A Routine has posted a report.",
        {
          type: "routine_report",
          workspaceId,
          botId,
          routineId,
          messageId,
          ...(runId ? { runId } : {}),
        },
        failure,
      );
    } catch {
      failure("device_lookup_error");
    }
  };
}

export function createBudgetPush(db: Db, options: PushOptions = {}) {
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
  return async ({ workspaceId, botId }: { workspaceId: string; botId: string }) => {
    const failure = (code: string | number) =>
      warn({ event: "expo_budget_push_failed", botId, code });
    try {
      const day = (options.now?.() ?? new Date()).toISOString().slice(0, 10);
      if (
        !(await noticeDelivery(db, options, {
          workspaceId,
          eventKey: "budget:" + botId + ":" + day,
          kind: "budget_alert",
          title: inboxBudget({}, { locale: "en" }),
          body: "",
          targetPath: consoleBase(workspaceId) + "/bots/" + botId,
        }))
      )
        return;
      const devices = await db
        .select(deviceFields)
        .from(workspaces)
        .innerJoin(pushTokens, eq(workspaces.ownerId, pushTokens.userId))
        .where(eq(workspaces.id, workspaceId));
      await push(
        devices,
        (locale) => budgetNotificationBody({}, { locale }),
        { type: "budget_limit", workspaceId, botId },
        failure,
      );
    } catch {
      failure("device_lookup_error");
    }
  };
}

export function createThresholdPush(db: Db, options: PushOptions = {}) {
  const send = createExpoPush(db, options);
  return async (notice: {
    userId: string;
    workspaceId: string;
    threshold: 80 | 100;
    eventKey: string;
  }) => {
    const { userId, workspaceId, threshold, eventKey } = notice;
    const message = threshold === 80 ? usageWarning : usageLimit;
    const [inserted] = await db
      .insert(notifications)
      .values({
        userId,
        workspaceId,
        eventKey,
        kind: "budget_alert",
        title: message({}, { locale: "en" }),
        body: "",
        targetPath: consoleBase(workspaceId) + "/settings",
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    if (!inserted) return;
    await options.changed?.(workspaceId);
    const now = options.now?.() ?? new Date();
    if (
      !(await pushAllowed({
        workspaceId,
        kind: "budget_alert",
        userId,
        quiet: isQuiet(await getQuiet(db, userId), now),
        now,
        redis: options.redis,
        database: options.database,
      }))
    )
      return;
    const devices = await db
      .select(deviceFields)
      .from(pushTokens)
      .where(eq(pushTokens.userId, userId));
    await send(
      devices,
      (locale) => message({}, { locale: locale ?? "en" }),
      { type: "usage_budget", workspaceId },
      (code) => options.warn?.({ event: "expo_budget_push_failed", botId: workspaceId, code }),
    );
  };
}
