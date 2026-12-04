import type { Db } from "@kipivo/db/factory";
import { notifications, pushTokens, workspaces } from "@kipivo/db/schema";
import {
  budgetNotificationBody,
  inboxBudget,
  inboxRoutine,
  usageLimit,
  usageWarning,
} from "@kipivo/i18n/messages";
import { eq } from "drizzle-orm";
import { log } from "./observability";
import { getQuiet, isQuiet } from "./productivity/notifications";
import {
  consoleBase,
  createExpoPush,
  deviceFields,
  noticeDelivery,
  pushAllowed,
  type PushOptions,
} from "./push-delivery";
import type { RoutineReportNotice } from "./routines/routine-report";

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
