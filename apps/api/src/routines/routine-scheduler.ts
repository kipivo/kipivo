import { log } from "../observability";
import type { RedisClient } from "bun";
import { and, asc, eq, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import {
  addBotMessage,
  dispatchBotMessageInTransaction,
  lockWorkspaceBot,
  publishBotDispatch,
  type BotServices,
} from "../bots/bots";
import type { Tx } from "@kipivo/db/factory";
import { cloudTurns, messages, routines, runs } from "@kipivo/db/schema";
import { planRoutine } from "./routine-schedule";
import { routineDeferred, routineMissedDeadline } from "@kipivo/i18n/messages";
import { quietRoutineMarker } from "./routine-report";
import type { Routine } from "./routines";

const defaultIntervalMs = 30_000;
const batchSize = 32;
const finishLease = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if ARGV[2] == '0' then return redis.call('DEL', KEYS[1]) end
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])`;

type SchedulerOptions = { redis: RedisClient; database: string; intervalMs?: number };

export const routineLeaseKey = (database: string) => `kipivo:routines:scheduler:${database}`;

async function processRoutine(tx: Tx, routine: Routine, now: Date) {
  const { id, workspaceId, botId, endsAt } = routine;
  const bot = await lockWorkspaceBot(tx, workspaceId, botId);
  const due =
    routine.nextRunAt && routine.nextRunAt <= now && (!endsAt || routine.nextRunAt <= endsAt);
  if (due && bot && routine.mode === "in_chat") {
    const [activeRuns, activeTurns] = await Promise.all([
      tx
        .select({ since: runs.createdAt })
        .from(runs)
        .where(
          and(
            eq(runs.botId, botId),
            inArray(runs.status, ["queued", "dispatching", "running", "cancelling", "merging"]),
            or(
              isNull(runs.routineId),
              notExists(
                tx
                  .select({ id: messages.id })
                  .from(messages)
                  .where(and(eq(messages.id, runs.messageId), eq(messages.kind, "run_card"))),
              ),
            ),
          ),
        )
        .orderBy(asc(runs.createdAt))
        .limit(1),
      tx
        .select({ since: messages.createdAt })
        .from(cloudTurns)
        .innerJoin(messages, eq(messages.id, cloudTurns.id))
        .where(
          and(
            eq(cloudTurns.botId, botId),
            eq(cloudTurns.isolated, false),
            inArray(cloudTurns.status, ["queued", "running"]),
          ),
        )
        .orderBy(asc(messages.createdAt))
        .limit(1),
    ]);
    if (activeRuns.length || activeTurns.length) {
      const stale =
        activeRuns.some(({ since }) => since.getTime() <= now.getTime() - 300_000) ||
        activeTurns.some(({ since }) => since && since.getTime() <= now.getTime() - 300_000);
      const delayed = new Date(now.getTime() + (stale ? 300_000 : 30_000));
      const nextRunAt = !endsAt || delayed <= endsAt ? delayed : null;
      await tx.update(routines).set({ nextRunAt, enabled: !!nextRunAt }).where(eq(routines.id, id));
      if (stale || !nextRunAt)
        await addBotMessage(tx, {
          botId,
          role: "system",
          kind: "routine_report",
          content:
            routine.name +
            "\n\n" +
            (nextRunAt ? routineDeferred : routineMissedDeadline)({}, { locale: "en" }),
        });
      return { workspaceId, dispatch: undefined };
    }
  }
  // One dispatch covers overdue occurrences. The next occurrence starts after this pass,
  // so a recovery after downtime cannot enqueue an unbounded backlog.
  const nextRunAt = bot && due ? planRoutine(routine, now) : null;
  const dispatch =
    due && bot?.defaultProjectId
      ? await dispatchBotMessageInTransaction(tx, bot, {
          source: "routine",
          routineId: id,
          mode: routine.mode,
          title: routine.name,
          content: routine.onlyNotifyOnChange
            ? Buffer.from(routine.prompt.slice(0, 31_700)).toString() +
              "\n\nIf the report confirms no meaningful change and no anomaly, put " +
              quietRoutineMarker +
              " on its own first line."
            : routine.prompt,
        })
      : undefined;
  const enabled = nextRunAt !== null;
  await tx
    .update(routines)
    .set({
      enabled,
      nextRunAt,
      ...(dispatch?.run || dispatch?.cloudTurn ? { lastRunAt: now } : {}),
    })
    .where(eq(routines.id, id));
  if (bot && endsAt && !enabled) {
    await addBotMessage(tx, {
      botId,
      role: "system",
      kind: "text",
      content: `Routine “${routine.name}” has ended. Its schedule is now disabled.`,
    });
  }
  return { workspaceId, dispatch };
}

export async function dispatchDueRoutines(services: BotServices, now = new Date()) {
  const changes = await services.db.transaction(async (tx) => {
    // A paused process can outlive its Redis lease. The transaction lock fences the
    // whole database pass and the row locks serialize schedule edits with dispatch.
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(832281, 2) as acquired`,
    );
    if (!lock?.acquired) return [];
    const due = await tx
      .select()
      .from(routines)
      .where(
        and(
          routines.enabled,
          isNull(routines.deletedAt),
          or(
            lte(routines.nextRunAt, now),
            and(isNull(routines.nextRunAt), lte(routines.endsAt, now)),
          ),
        ),
      )
      .orderBy(asc(sql`coalesce(${routines.nextRunAt}, ${routines.endsAt})`), asc(routines.id))
      .limit(batchSize)
      .for("no key update", { skipLocked: true });
    const changes = [];
    for (const row of due) changes.push(await processRoutine(tx, row, now));
    return changes;
  });
  await Promise.all(
    changes.map(({ workspaceId, dispatch }) =>
      dispatch
        ? publishBotDispatch(services, workspaceId, dispatch)
        : services.realtime.changed(workspaceId),
    ),
  );
  return changes.flatMap(({ dispatch }) => (dispatch?.run ? [dispatch.run.id] : []));
}

export async function runRoutineSchedulerPass(
  services: BotServices,
  { redis, database, intervalMs = defaultIntervalMs }: SchedulerOptions,
  now = new Date(),
) {
  const key = routineLeaseKey(database);
  const owner = Bun.randomUUIDv7();
  const ttl = String(Math.max(60_000, intervalMs));
  const started = performance.now();
  if ((await redis.send("SET", [key, owner, "NX", "PX", ttl])) !== "OK") return [];
  let remaining = 0;
  try {
    const dispatched = await dispatchDueRoutines(services, now);
    // Keep a database-wide cadence when instances' timers fire at different offsets.
    remaining = Math.max(0, Math.floor(intervalMs - (performance.now() - started)));
    return dispatched;
  } finally {
    await redis.send("EVAL", [finishLease, "1", key, owner, String(remaining)]);
  }
}

export function startRoutineScheduler(services: BotServices, options: SchedulerOptions) {
  let pending: Promise<unknown> | undefined;
  const tick = () => {
    pending ??= runRoutineSchedulerPass(services, options)
      .catch(() => log("error", "routine_scheduler_failed"))
      .finally(() => {
        pending = undefined;
      });
  };
  const timer = setInterval(tick, options.intervalMs ?? defaultIntervalMs);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await pending;
  };
}
