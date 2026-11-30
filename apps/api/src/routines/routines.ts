import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { ownedWorkspace } from "../access";
import { ownedBot, type BotServices } from "../bots/bots";
import type { Db, Tx } from "../db";
import { bots, messages, routines, runs, workspaces } from "../db/schema";
import { planRoutine } from "./routine-schedule";

export type Routine = typeof routines.$inferSelect;
type RoutineInputs = RpcInput["routines"];
type RoutineServices = Pick<BotServices, "db" | "realtime">;

function routineDto({ endsAt, nextRunAt, lastRunAt, deletedAt: _deletedAt, ...row }: Routine) {
  return {
    ...row,
    endsAt: endsAt?.toISOString() ?? null,
    nextRunAt: nextRunAt?.toISOString() ?? null,
    lastRunAt: lastRunAt?.toISOString() ?? null,
  };
}

async function ownedRoutine(tx: Tx, userId: string, routineId: string) {
  const [row] = await tx
    .select({ routine: routines })
    .from(routines)
    .innerJoin(bots, and(eq(bots.id, routines.botId), eq(bots.workspaceId, routines.workspaceId)))
    .innerJoin(workspaces, eq(workspaces.id, routines.workspaceId))
    .where(
      and(
        eq(routines.id, routineId),
        eq(workspaces.ownerId, userId),
        isNull(routines.deletedAt),
        isNull(bots.deletedAt),
      ),
    )
    .for("no key update", { of: routines });
  if (!row) throw new ORPCError("NOT_FOUND");
  return row.routine;
}

export async function listRoutines(db: Db, userId: string, { botId }: RoutineInputs["list"]) {
  const bot = await ownedBot(db, userId, botId);
  const rows = await db
    .select()
    .from(routines)
    .where(
      and(
        eq(routines.botId, botId),
        eq(routines.workspaceId, bot.workspaceId),
        isNull(routines.deletedAt),
      ),
    )
    .orderBy(asc(routines.name), asc(routines.id));
  return rows.map(routineDto);
}

export async function listWorkspaceRoutines(
  db: Db,
  userId: string,
  { workspaceId }: RoutineInputs["listWorkspace"],
) {
  await ownedWorkspace(db, userId, workspaceId);
  const activeBots = and(eq(bots.workspaceId, workspaceId), isNull(bots.deletedAt));
  const [definitions, reports] = await Promise.all([
    db
      .select({ routine: routines, botName: bots.name })
      .from(routines)
      .innerJoin(bots, and(eq(bots.id, routines.botId), eq(bots.workspaceId, routines.workspaceId)))
      .where(and(activeBots, eq(routines.workspaceId, workspaceId), isNull(routines.deletedAt)))
      .orderBy(asc(bots.name), asc(bots.id), asc(routines.name), asc(routines.id)),
    db
      .select({
        id: messages.id,
        botId: bots.id,
        botName: bots.name,
        runId: messages.runId,
        runnerId: runs.runnerId,
        summary: sql<string>`left(${messages.content}, 500)`,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .innerJoin(bots, eq(bots.id, messages.botId))
      .leftJoin(runs, and(eq(runs.id, messages.runId), eq(runs.botId, messages.botId)))
      .where(and(activeBots, eq(messages.kind, "routine_report")))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(50),
  ]);
  return {
    routines: definitions.map(({ routine, botName }) => ({ ...routineDto(routine), botName })),
    reports: reports.map((report) => ({ ...report, createdAt: report.createdAt.toISOString() })),
  };
}

function validateText(...fields: (string | undefined)[]) {
  for (const value of fields) {
    if (value?.includes("\0") || (value && Buffer.from(value).toString() !== value))
      throw new ORPCError("BAD_REQUEST");
  }
}

function dateField(value: string | null | undefined) {
  return value ? new Date(value) : null;
}

export async function createRoutine(
  { db, realtime }: RoutineServices,
  userId: string,
  { botId, endsAt: deadline, enabled = true, ...input }: RoutineInputs["create"],
) {
  validateText(input.name, input.cron, input.timezone, input.prompt);
  const routine = await db.transaction(async (tx) => {
    const bot = await ownedBot(tx, userId, botId, true);
    if (enabled && !bot.defaultProjectId) {
      throw new ORPCError("BAD_REQUEST", {
        message: "An enabled Routine requires a default project",
      });
    }
    const schedule = { ...input, endsAt: dateField(deadline) };
    const nextRunAt = planRoutine(schedule, new Date());
    const [created] = await tx
      .insert(routines)
      .values({
        ...schedule,
        botId,
        workspaceId: bot.workspaceId,
        enabled,
        nextRunAt: enabled ? nextRunAt : null,
      })
      .returning();
    if (!created) throw new Error("Routine creation did not return a row");
    return created;
  });
  await realtime.changed(routine.workspaceId);
  return routineDto(routine);
}

export async function updateRoutine(
  { db, realtime }: RoutineServices,
  userId: string,
  { routineId, endsAt: deadline, enabled: enabledInput, ...input }: RoutineInputs["update"],
) {
  validateText(input.name, input.cron, input.timezone, input.prompt);
  const routine = await db.transaction(async (tx) => {
    const current = await ownedRoutine(tx, userId, routineId);
    const bot = await ownedBot(tx, userId, current.botId, true);
    const enabled = enabledInput ?? current.enabled;
    if (enabled && !bot.defaultProjectId) {
      throw new ORPCError("BAD_REQUEST", {
        message: "An enabled Routine requires a default project",
      });
    }
    const schedule = {
      cron: input.cron ?? current.cron,
      timezone: input.timezone ?? current.timezone,
      endsAt: deadline === undefined ? current.endsAt : dateField(deadline),
    };
    const timingChanged =
      input.cron !== undefined || input.timezone !== undefined || deadline !== undefined;
    // Preserve due work when editing the prompt, mode, or name. Replan an explicit schedule edit.
    const planned =
      timingChanged || (enabled && !current.enabled)
        ? planRoutine(schedule, new Date())
        : current.nextRunAt;
    const [updated] = await tx
      .update(routines)
      .set({ ...input, ...schedule, enabled, nextRunAt: enabled ? planned : null })
      .where(eq(routines.id, routineId))
      .returning();
    if (!updated) throw new Error("Routine update did not return a row");
    return updated;
  });
  await realtime.changed(routine.workspaceId);
  return routineDto(routine);
}

export async function removeRoutine(
  { db, realtime }: RoutineServices,
  userId: string,
  { routineId }: RoutineInputs["remove"],
) {
  const workspaceId = await db.transaction(async (tx) => {
    const current = await ownedRoutine(tx, userId, routineId);
    await tx
      .update(routines)
      .set({ deletedAt: new Date(), enabled: false, nextRunAt: null })
      .where(eq(routines.id, current.id));
    return current.workspaceId;
  });
  await realtime.changed(workspaceId);
  return {};
}
