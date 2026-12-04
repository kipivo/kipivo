import { botLimitMessage } from "@kipivo/i18n/errors";
import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db, Tx } from "@kipivo/db/factory";
import { cloudTurns, messages } from "@kipivo/db/schema";
import { log } from "../observability";
import { addBotMessage, lockWorkspaceBot, type BotServices } from "./bots";
import { promptKnowledge } from "./memory";

type Turn = typeof cloudTurns.$inferSelect;
const priorTurn = alias(cloudTurns, "prior_turn");
export const staleCloudTurnMs = 5 * 60_000;
export const cloudTurnPriority = sql`case when ${cloudTurns.source} = 'routine' then 1 else 0 end`;
const spendingLimit = "spending_limit_reached";

export const cloudBudgetKey = (database: string, workspaceId: string, now = new Date()) =>
  `kipivo:cloud:budget:${database}:${workspaceId}:${now.toISOString().slice(0, 10)}`;

async function ensureReply(tx: Tx, turn: Turn) {
  if (turn.replyId) return turn.replyId;
  const reply = await addBotMessage(tx, {
    botId: turn.botId,
    role: "assistant",
    kind: turn.guestQuestion ? "external_question" : turn.isolated ? "routine_report" : "text",
    content: "",
  });
  await tx.update(cloudTurns).set({ replyId: reply.id }).where(eq(cloudTurns.id, turn.id));
  return reply.id;
}

const hasRecordedDispatch = (turn: Turn) => turn.runId !== null || turn.approvalId !== null;

async function reconcileInterruptedTurn(tx: Tx, turn: Turn) {
  const replyId = await ensureReply(tx, turn);
  const [reply] = await tx
    .select({ content: messages.content })
    .from(messages)
    .where(eq(messages.id, replyId));
  const status = reply?.content.trim() ? "complete" : "failed";
  if (status === "failed") {
    const action = turn.runId ? "a background Run" : "an approval request";
    await tx
      .update(messages)
      .set({
        content: `This turn was interrupted after initiating ${action}. It was not retried to avoid duplicate actions.`,
      })
      .where(eq(messages.id, replyId));
  }
  await tx.update(cloudTurns).set({ status }).where(eq(cloudTurns.id, turn.id));
}

export async function releaseCloudTurn(db: Db, turn: Turn) {
  return db.transaction(async (tx) => {
    const [claimed] = await tx
      .select()
      .from(cloudTurns)
      .where(
        and(
          eq(cloudTurns.id, turn.id),
          eq(cloudTurns.claimId, turn.claimId!),
          eq(cloudTurns.status, "running"),
        ),
      )
      .for("update");
    if (!claimed) return false;
    if (hasRecordedDispatch(claimed)) {
      await reconcileInterruptedTurn(tx, claimed);
      return true;
    }
    await tx
      .update(cloudTurns)
      .set({ status: "queued", claimId: null, startedAt: null })
      .where(eq(cloudTurns.id, claimed.id));
    return false;
  });
}

export async function claimCloudTurn(
  { db, realtime }: BotServices,
  database: string,
  turn: Turn,
  recovery: boolean,
) {
  return db.transaction(async (tx) => {
    const bot = await lockWorkspaceBot(tx, turn.workspaceId, turn.botId);
    const [another] = await tx
      .select({ id: cloudTurns.id })
      .from(cloudTurns)
      .where(
        and(
          eq(cloudTurns.botId, turn.botId),
          eq(cloudTurns.status, "running"),
          recovery ? ne(cloudTurns.id, turn.id) : undefined,
        ),
      );
    if (another) return;
    // Recheck the queue under the Bot lock so a routine cannot jump a newly queued user turn.
    const [next] = recovery
      ? [turn]
      : await tx
          .select({ id: cloudTurns.id })
          .from(cloudTurns)
          .where(
            and(
              eq(cloudTurns.botId, turn.botId),
              eq(cloudTurns.workspaceId, turn.workspaceId),
              eq(cloudTurns.status, "queued"),
            ),
          )
          .orderBy(asc(cloudTurnPriority), asc(cloudTurns.id))
          .limit(1)
          .for("update");
    if (!next) return;
    const now = new Date();
    const [claimed] = await tx
      .update(cloudTurns)
      .set({ status: "running", startedAt: now, claimId: Bun.randomUUIDv7() })
      .where(
        and(
          eq(cloudTurns.id, next.id),
          recovery
            ? and(
                eq(cloudTurns.status, "running"),
                lte(cloudTurns.startedAt, new Date(now.getTime() - staleCloudTurnMs)),
              )
            : eq(cloudTurns.status, "queued"),
        ),
      )
      .returning();
    if (!claimed) return;
    // Older workers could also leave a recorded dispatch on a requeued turn during shutdown.
    if (hasRecordedDispatch(claimed)) {
      await reconcileInterruptedTurn(tx, claimed);
      return { settled: true } as const;
    }
    if (
      !bot ||
      bot.runtimeMode !== "cloud_pi" ||
      (claimed.guestQuestion && !claimed.channelBindingId)
    ) {
      await tx.update(cloudTurns).set({ status: "failed" }).where(eq(cloudTurns.id, claimed.id));
      return { settled: true } as const;
    }
    const replyId = await ensureReply(tx, claimed);
    const budgetExhausted =
      !recovery &&
      claimed.source === "routine" &&
      (await realtime.redis.get(cloudBudgetKey(database, claimed.workspaceId, now)).catch(() => {
        log("warn", "cloud_budget_flag_check_failed", { workspace_id: claimed.workspaceId });
        return null;
      })) !== null;
    if (budgetExhausted) {
      await tx
        .update(messages)
        .set({ content: botLimitMessage(spendingLimit, "en"), failureCode: spendingLimit })
        .where(eq(messages.id, replyId));
      await tx.update(cloudTurns).set({ status: "failed" }).where(eq(cloudTurns.id, claimed.id));
      return { settled: true } as const;
    }
    if (claimed.replyId)
      await tx.update(messages).set({ content: "" }).where(eq(messages.id, replyId));
    claimed.replyId = replyId;
    const history = claimed.isolated
      ? []
      : await tx
          .select({ role: messages.role, content: messages.content })
          .from(messages)
          .leftJoin(priorTurn, eq(priorTurn.replyId, messages.id))
          .where(
            and(
              eq(messages.botId, bot.id),
              eq(messages.kind, "text"),
              or(
                and(isNull(priorTurn.id), lt(messages.id, claimed.id)),
                and(eq(priorTurn.status, "complete"), lt(priorTurn.id, claimed.id)),
              ),
              inArray(messages.role, ["user", "assistant"]),
            ),
          )
          .orderBy(sql`coalesce(${priorTurn.id}, ${messages.id}) desc`, desc(messages.id))
          .limit(24);
    const contextual = claimed.guestQuestion
      ? ""
      : await promptKnowledge(tx, claimed.workspaceId, claimed.botId, claimed.content);
    return { settled: false, claimed, bot, history, contextual } as const;
  });
}
