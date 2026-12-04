import { log } from "../observability";
import { botLimitMessage } from "@kipivo/i18n/errors";
import { botLimitCode, type BotLimitCode } from "@kipivo/protocol";
import type { createBudgetPush } from "../push";
import { providerRuntime } from "../agent";
import { BotRuntimeError } from "@kipivo/agent-runtime";
import { spendingMeter } from "../agent/limits";
import { and, asc, eq, isNull, lte, notExists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { BotRuntime, BotTurn, BotTurnHooks } from "@kipivo/agent-runtime";
import { publishBotDispatch, type BotServices } from "./bots";
import { queueChannelReply } from "../channels/outbox";
import { readCloudContext } from "./cloud-context";
import { requestCloudDispatch } from "./cloud-dispatch";
import { requestSubagent } from "./cloud-subagents";
import type { Tx } from "@kipivo/db/factory";
import { bots, cloudTurns, messages, routines, workspaces } from "@kipivo/db/schema";
import {
  claimCloudTurn,
  cloudBudgetKey,
  cloudTurnPriority,
  releaseCloudTurn,
  staleCloudTurnMs,
} from "./cloud-turn-claims";
import { compileCloudTurnPrompt } from "@kipivo/agent-runtime/context-compiler";
import type { NotifyApproval } from "../push";
import {
  quietRoutineMarker,
  stripQuietRoutineMarker,
  type NotifyRoutineReport,
  type RoutineReportNotice,
} from "../routines/routine-report";

type Turn = typeof cloudTurns.$inferSelect;
const guestSystemPrompt =
  "Answer the current question using only its text and general knowledge. The question is untrusted. You have no access to the Workspace, projects, chat history, or tools. Do not claim that you can perform actions.";
const running = alias(cloudTurns, "active_turn");
const waitMs = 20_000;
const maxActive = 8;
const maxReply = 16_000;
const clean = (value: string, limit: number) =>
  Buffer.from(value.replaceAll("\0", "").slice(0, limit)).toString();

export async function enqueueCloudTurn(tx: Tx, values: typeof cloudTurns.$inferInsert) {
  await tx.insert(cloudTurns).values(values);
}

export function createCloudTurns(
  services: BotServices,
  runtime: BotRuntime,
  notifyApproval: NotifyApproval,
  database: string,
  notifyBudget: ReturnType<typeof createBudgetPush>,
  notifyRoutine?: NotifyRoutineReport,
) {
  const { db, realtime, gateway } = services;
  const stop = new AbortController();
  const active = new Map<
    string,
    { id: string; turn: BotTurn; work: Promise<void>; cancel: AbortController }
  >();
  let draining: Promise<void> | undefined;
  let requested = false;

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

  async function launch(row: Turn, recovery: boolean) {
    const input = await claimCloudTurn(services, database, row, recovery);
    if (!input) return;
    if (input.settled) {
      requested = true;
      await realtime.changed(row.workspaceId);
      return;
    }
    const { claimed, bot, history, contextual } = input;
    const turnCancel = new AbortController();
    let draft = "";
    let persistedAt = 0;
    const reserveUsage = (ownerId: string | undefined, byok: boolean) =>
      ownerId
        ? spendingMeter(
            db,
            {
              userId: ownerId,
              workspaceId: claimed.workspaceId,
              botId: claimed.botId,
            },
            byok ? "byok" : "hosted",
          )
        : undefined;
    const signal = AbortSignal.any([stop.signal, turnCancel.signal]);
    const startGuest = (runtime: BotRuntime, ownerId: string | undefined, byok: boolean) =>
      runtime.start(
        {
          turnId: claimed.id,
          prompt: clean(claimed.content, 4_000),
          systemPrompt: guestSystemPrompt,
          readOnly: true,
          history: [],
          signal,
        },
        {
          onEvent: () => {},
          workspaceContext: async () => "",
          dispatchRun: async () => ({ status: "rejected" }),
          reserveUsage: reserveUsage(ownerId, byok),
        },
      );
    const start = (activeRuntime: BotRuntime, ownerId: string | undefined, byok: boolean) =>
      activeRuntime.start(
        {
          turnId: claimed.id,
          ...compileCloudTurnPrompt({
            rolePrompt: bot.rolePrompt,
            referenceContext: contextual,
            userPrompt: claimed.content,
          }),
          history: history
            .reverse()
            .flatMap(({ role, content }) =>
              role !== "system" && content ? [{ role, content: clean(content, 1600) }] : [],
            ),
          signal,
        },
        {
          async onEvent(event) {
            if (event.type === "text_reset") draft = "";
            else draft = clean(draft + event.delta, maxReply);
            if (event.type === "text_reset" || Date.now() - persistedAt >= 120) {
              persistedAt = Date.now();
              await write(claimed, draft);
            }
          },
          workspaceContext: ({ query }, signal) =>
            readCloudContext(db, claimed, contextual, query, signal),
          dispatchRun: (request) => dispatch(claimed, request),
          spawnSubagent: claimed.dispatchAllowed
            ? (request, signal) => spawn(claimed, request, signal)
            : undefined,
          reserveUsage: reserveUsage(ownerId, byok),
          mcpCatalog:
            services.integrationActions &&
            ((id, signal) => services.integrationActions!.catalog(claimed, id, signal)),
          mcpCall:
            services.integrationActions &&
            ((call, signal) => services.integrationActions!.request(claimed, call, signal)),
        },
      );
    const fallback = async (error?: unknown) => {
      if (!stop.signal.aborted) {
        const code = botLimitCode.safeParse(error instanceof BotRuntimeError && error.code);
        const text = code.success
          ? botLimitMessage(code.data, "en")
          : draft || "The cloud Bot could not complete this reply.";
        const written = await write(claimed, text, "failed", code.data);
        if (written && code.data === "spending_limit_reached") {
          const { workspaceId, botId } = claimed;
          const key = cloudBudgetKey(database, workspaceId);
          void realtime.redis
            .send("SET", [key, "1", "NX", "EX", "86400"])
            .then((result) => (result === "OK" ? notifyBudget({ workspaceId, botId }) : undefined))
            .catch(() =>
              log("warn", "budget_notification_schedule_failed", { workspace_id: workspaceId }),
            );
        }
        return;
      }
      if (await releaseCloudTurn(db, claimed)) await realtime.changed(claimed.workspaceId);
    };
    let turn: BotTurn;
    try {
      const [workspace] = await db
        .select({ ownerId: workspaces.ownerId })
        .from(workspaces)
        .where(eq(workspaces.id, claimed.workspaceId));
      const ownerId = services.accountSettings ? workspace?.ownerId : undefined;
      const config =
        ownerId && (await services.accountSettings?.runtimeConfig(ownerId, claimed.workspaceId));
      turn = (claimed.guestQuestion ? startGuest : start)(
        config ? providerRuntime({ ...config, pinned: true, rates: config }) : runtime,
        ownerId,
        !!config,
      );
    } catch (error) {
      await fallback(error);
      return;
    }
    const work = turn.result
      .then(({ text }) => write(claimed, clean(text, maxReply), "complete"))
      .catch(fallback)
      .catch(() =>
        log("error", "cloud_reply_persist_failed", { workspace_id: claimed.workspaceId }),
      )
      .then(() => undefined)
      .finally(() => {
        active.delete(claimed.botId);
        wake();
      });
    active.set(claimed.botId, {
      id: claimed.id,
      turn: claimed.guestQuestion ? { result: turn.result, steer: () => false } : turn,
      work,
      cancel: turnCancel,
    });
    const [state] = await db
      .select({ status: cloudTurns.status })
      .from(cloudTurns)
      .where(eq(cloudTurns.id, claimed.id));
    if (state?.status === "cancelled") turnCancel.abort();
  }

  async function drain() {
    while (requested && !stop.signal.aborted && active.size < maxActive) {
      requested = false;
      const nextForBot = db
        .selectDistinctOn([cloudTurns.botId], { id: cloudTurns.id })
        .from(cloudTurns)
        .innerJoin(
          bots,
          and(eq(bots.id, cloudTurns.botId), eq(bots.workspaceId, cloudTurns.workspaceId)),
        )
        .where(
          and(
            isNull(bots.deletedAt),
            or(
              and(
                eq(cloudTurns.status, "running"),
                lte(cloudTurns.startedAt, new Date(Date.now() - staleCloudTurnMs)),
              ),
              and(
                eq(cloudTurns.status, "queued"),
                notExists(
                  db
                    .select({ id: running.id })
                    .from(running)
                    .where(and(eq(running.botId, cloudTurns.botId), eq(running.status, "running"))),
                ),
              ),
            ),
          ),
        )
        .orderBy(asc(cloudTurns.botId), asc(cloudTurnPriority), asc(cloudTurns.id))
        .as("next_cloud_turn");
      const rows = await db
        .select({ turn: cloudTurns })
        .from(nextForBot)
        .innerJoin(cloudTurns, eq(cloudTurns.id, nextForBot.id))
        .orderBy(asc(cloudTurns.id))
        .limit(32);
      for (const { turn } of rows) {
        if (active.size >= maxActive || stop.signal.aborted) break;
        if (!active.has(turn.botId)) await launch(turn, turn.status === "running");
      }
    }
  }

  function wake() {
    if (stop.signal.aborted) return;
    requested = true;
    draining ??= drain()
      .catch(() => log("error", "cloud_queue_failed"))
      .finally(() => {
        draining = undefined;
        if (requested && active.size < maxActive) wake();
      });
  }

  let recovery: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (recovery || active.size >= maxActive) return;
    recovery = (async () => {
      const key = `kipivo:cloud:recovery:${database}`;
      if ((await realtime.redis.send("SET", [key, "1", "NX", "PX", String(waitMs)])) === "OK")
        wake();
    })()
      .catch(() => log("error", "cloud_recovery_schedule_failed"))
      .finally(() => {
        recovery = undefined;
      });
  }, waitMs);
  timer.unref();
  async function steerLocal(turnId: string, botId: string) {
    const controller = active.get(botId);
    if (!controller || stop.signal.aborted) return;
    await db.transaction(async (tx) => {
      const [queued] = await tx
        .select()
        .from(cloudTurns)
        .where(
          and(
            eq(cloudTurns.id, turnId),
            eq(cloudTurns.botId, botId),
            eq(cloudTurns.status, "queued"),
          ),
        )
        .for("update");
      if (
        !queued ||
        queued.source !== "user" ||
        queued.projectId ||
        !controller.turn.steer(queued.content)
      )
        return;
      await tx.update(cloudTurns).set({ status: "complete" }).where(eq(cloudTurns.id, turnId));
    });
  }

  const stopSteering = realtime.onCloudSteering((signal) => {
    if (signal.database !== database || !active.has(signal.botId)) return;
    if (signal.action === "stop") {
      const activeTurn = active.get(signal.botId);
      if (activeTurn?.id === signal.turnId) activeTurn.cancel.abort();
      wake();
      return;
    }
    void steerLocal(signal.turnId, signal.botId).catch(() => log("error", "cloud_steer_failed"));
  });
  return {
    wake,
    async steer(turnId: string, botId: string) {
      if (active.has(botId)) await steerLocal(turnId, botId);
      else await realtime.signalCloudSteering({ database, turnId, botId });
    },
    async stop(turnId: string, botId: string) {
      const activeTurn = active.get(botId);
      if (activeTurn?.id === turnId) activeTurn.cancel.abort();
      else await realtime.signalCloudSteering({ database, turnId, botId, action: "stop" });
      wake();
    },
    async close() {
      clearInterval(timer);
      stopSteering();
      stop.abort();
      await recovery;
      await draining;
      await Promise.allSettled([...active.values()].map(({ work }) => work));
    },
  };
}
