import type { BotTurnHooks } from "@kipivo/agent-runtime";
import { cloudTurns, messages, routines } from "@kipivo/db/schema";
import type { BotLimitCode } from "@kipivo/protocol";
import { and, eq } from "drizzle-orm";
import { queueChannelReply } from "../channels/outbox";
import { log } from "../observability";
import type { NotifyApproval } from "../push";
import {
  quietRoutineMarker,
  stripQuietRoutineMarker,
  type NotifyRoutineReport,
  type RoutineReportNotice,
} from "../routines/routine-report";
import { publishBotDispatch, type BotServices } from "./bots";
import { requestCloudDispatch } from "./cloud-dispatch";
import { requestSubagent } from "./cloud-subagents";

type Turn = typeof cloudTurns.$inferSelect;

export function createCloudTurnEffects(
  services: BotServices,
  notifyApproval: NotifyApproval,
  notifyRoutine?: NotifyRoutineReport,
) {
  const { db, realtime, gateway } = services;

  async function write(
    turn: Turn,
    text: string,
    status?: "complete" | "failed",
    failureCode?: BotLimitCode,
  ) {
    if (!turn.claimId || !turn.replyId) return;
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: cloudTurns.id, runId: cloudTurns.runId, approvalId: cloudTurns.approvalId })
        .from(cloudTurns)
        .where(
          and(
            eq(cloudTurns.id, turn.id),
            eq(cloudTurns.claimId, turn.claimId!),
            eq(cloudTurns.status, "running"),
          ),
        )
        .for("update");
      if (!row) return;
      const routineId = status && turn.source === "routine" ? turn.routineId : undefined;
      const [routine] = routineId
        ? await tx
            .select({ quiet: routines.onlyNotifyOnChange })
            .from(routines)
            .where(eq(routines.id, routineId))
        : [];
      const quiet =
        !!routine?.quiet &&
        status === "complete" &&
        !row.runId &&
        !row.approvalId &&
        text.startsWith(quietRoutineMarker + "\n");
      const archived = routineId ? stripQuietRoutineMarker(text) : text;
      await tx
        .update(messages)
        .set({ content: archived, failureCode, kind: quiet ? "routine_report" : undefined })
        .where(eq(messages.id, turn.replyId!));
      if (status) {
        await tx.update(cloudTurns).set({ status }).where(eq(cloudTurns.id, turn.id));
        if (turn.source === "external" && text && (!turn.guestQuestion || turn.channelBindingId))
          await queueChannelReply(tx, {
            botId: turn.botId,
            messageId: turn.replyId!,
            text,
            bindingId: turn.channelBindingId ?? undefined,
          });
      }
      let report: RoutineReportNotice | undefined;
      if (routineId && routine && !row.runId && !row.approvalId)
        report = {
          workspaceId: turn.workspaceId,
          botId: turn.botId,
          routineId,
          messageId: turn.replyId!,
          summaryDigestSource: archived,
          silent: quiet,
        };
      return { report };
    });
    if (!updated) return;
    await realtime.changed(turn.workspaceId);
    if (status && turn.source === "external") gateway.flushChannels();
    if (updated.report) notifyRoutine?.(updated.report);
    return true;
  }

  async function dispatch(turn: Turn, input: Parameters<BotTurnHooks["dispatchRun"]>[0]) {
    if (!turn.claimId || input.idempotencyKey !== turn.id) return { status: "rejected" } as const;
    const { result, run, projectId, approval } = await db.transaction((tx) =>
      requestCloudDispatch(tx, turn.id, turn.claimId!, turn.workspaceId, input.prompt),
    );
    if (run && projectId) await publishBotDispatch(services, turn.workspaceId, { run, projectId });
    if (approval) {
      await realtime.changed(turn.workspaceId);
      notifyApproval({ approvalId: approval.id, workspaceId: turn.workspaceId, botId: turn.botId });
      gateway.flushChannels();
    }
    return result;
  }

  async function spawn(turn: Turn, input: unknown, signal: AbortSignal) {
    if (signal.aborted) return { status: "rejected" } as const;
    const { result, run, projectId, approval } = await db.transaction((tx) =>
      requestSubagent(tx, turn, input),
    );
    void (async () => {
      if (run && projectId)
        await publishBotDispatch(services, turn.workspaceId, { run, projectId });
      if (approval) {
        await realtime.changed(turn.workspaceId);
        notifyApproval({
          approvalId: approval.id,
          workspaceId: turn.workspaceId,
          botId: turn.botId,
        });
        gateway.flushChannels();
      }
    })().catch(() => log("error", "subagent_wake_failed", { workspace_id: turn.workspaceId }));
    return result;
  }

  return { write, dispatch, spawn };
}
