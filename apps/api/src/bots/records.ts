import { spendingSettings, type accountSettings } from "../settings/account";
import type { integrationActions } from "../integrations/actions";
import { isTerminal, runStatus, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, gt, isNull, notInArray, or, sql } from "drizzle-orm";
import { ownedWorkspace } from "../access";
import type { Db, Tx } from "../db";
import {
  approvals,
  bots,
  botTemplateSkills,
  projects,
  runs,
  runners,
  runnerTokens,
  sandboxComputers,
  tasks,
  workspaces,
} from "../db/schema";
import type { Realtime } from "../realtime";
import type { RunnerGateway } from "../runners/runner-gateway";

const terminalStates = runStatus.options.filter(isTerminal);
export type Bot = typeof bots.$inferSelect;
type CloudQueue = {
  wake(): void;
  steer(turnId: string, botId: string): Promise<void>;
  stop(turnId: string, botId: string): Promise<void>;
};
export type BotServices = {
  db: Db;
  realtime: Realtime;
  gateway: RunnerGateway;
  cloud?: CloudQueue;
  refineSuggestions?: (runId: string) => void;
  accountSettings?: ReturnType<typeof accountSettings>;
  integrationActions?: ReturnType<typeof integrationActions>;
};
export function botDto({ deletedAt: _deletedAt, createdAt, pinnedAt, snoozedUntil, ...row }: Bot) {
  return {
    ...row,
    createdAt: createdAt.toISOString(),
    ...(pinnedAt && { pinnedAt: pinnedAt.toISOString() }),
    ...(snoozedUntil && { snoozedUntil: snoozedUntil.toISOString() }),
  };
}

export async function ownedBot(db: Db | Tx, userId: string, botId: string, lock = false) {
  const query = db
    .select({ bot: bots })
    .from(bots)
    .innerJoin(workspaces, eq(workspaces.id, bots.workspaceId))
    .where(and(eq(bots.id, botId), eq(workspaces.ownerId, userId), isNull(bots.deletedAt)));
  const [row] = lock ? await query.for("no key update", { of: bots }) : await query;
  if (!row) throw new ORPCError("NOT_FOUND");
  return row.bot;
}

export async function listBots(db: Db, userId: string, workspaceId: string) {
  await ownedWorkspace(db, userId, workspaceId);
  const rows = await db
    .select()
    .from(bots)
    .where(and(eq(bots.workspaceId, workspaceId), isNull(bots.deletedAt)))
    .orderBy(sql`${bots.pinnedAt} desc nulls last`, asc(bots.name), asc(bots.id));
  return rows.map(botDto);
}

export async function botProject(db: Db | Tx, workspaceId: string, projectId: string) {
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId)));
  if (!project) throw new ORPCError("NOT_FOUND");
  return project;
}

async function checkBotComputer(
  db: Db | Tx,
  workspaceId: string,
  computerId: string,
  botId?: string,
) {
  const [computer] = await db
    .select({ id: sandboxComputers.id })
    .from(sandboxComputers)
    .where(
      and(
        eq(sandboxComputers.id, computerId),
        eq(sandboxComputers.workspaceId, workspaceId),
        or(
          eq(sandboxComputers.scope, "team"),
          botId ? eq(sandboxComputers.botId, botId) : undefined,
        ),
      ),
    );
  if (!computer) throw new ORPCError("NOT_FOUND");
}

async function checkBotRunner(db: Db | Tx, workspaceId: string, runnerId: string) {
  const [runner] = await db
    .select({ id: runners.id })
    .from(runners)
    .innerJoin(runnerTokens, eq(runnerTokens.runnerId, runners.id))
    .where(
      and(
        eq(runners.id, runnerId),
        eq(runners.workspaceId, workspaceId),
        eq(runners.kind, "local"),
        isNull(runnerTokens.revokedAt),
      ),
    );
  if (!runner) throw new ORPCError("NOT_FOUND");
}

function sanitizeBotFields<
  T extends {
    name?: string;
    rolePrompt?: string;
    defaultExecutor?: string;
    defaultModel?: string | null;
  },
>(fields: T) {
  for (const value of [
    fields.name,
    fields.rolePrompt,
    fields.defaultExecutor,
    fields.defaultModel,
  ]) {
    if (value?.includes("\0") || (value && Buffer.from(value).toString() !== value))
      throw new ORPCError("BAD_REQUEST");
  }
  return fields;
}

export async function createBot(
  { db, realtime, cloud }: BotServices,
  userId: string,
  input: RpcInput["bots"]["create"],
  templateSkillIds: string[] = [],
) {
  await ownedWorkspace(db, userId, input.workspaceId);
  if (input.runtimeMode === "cloud_pi" && !cloud) throw new ORPCError("SERVICE_UNAVAILABLE");
  if (input.defaultProjectId) await botProject(db, input.workspaceId, input.defaultProjectId);
  if (input.preferredRunnerId) await checkBotRunner(db, input.workspaceId, input.preferredRunnerId);
  if (input.sandboxComputerId)
    await checkBotComputer(db, input.workspaceId, input.sandboxComputerId);
  const defaultMode =
    input.approvalMode == null
      ? (await spendingSettings(db, userId, input.workspaceId)).effective.defaultApprovalMode
      : null;
  const bot = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(bots)
      .values(
        sanitizeBotFields({
          ...input,
          approvalMode: input.approvalMode ?? defaultMode ?? undefined,
        }),
      )
      .returning();
    if (!created) throw new Error("Bot creation did not return a row");
    if (templateSkillIds.length)
      await tx
        .insert(botTemplateSkills)
        .values(templateSkillIds.map((skillId) => ({ botId: created.id, skillId })));
    return created;
  });
  await realtime.changed(bot.workspaceId);
  return botDto(bot);
}

export async function updateBot(
  { db, realtime, cloud }: BotServices,
  userId: string,
  { botId, ...fields }: RpcInput["bots"]["update"],
) {
  const bot = await db.transaction(async (tx) => {
    const current = await ownedBot(tx, userId, botId, true);
    if (fields.runtimeMode === "cloud_pi" && current.runtimeMode !== "cloud_pi" && !cloud)
      throw new ORPCError("SERVICE_UNAVAILABLE");
    if (fields.defaultProjectId) await botProject(tx, current.workspaceId, fields.defaultProjectId);
    if (fields.preferredRunnerId)
      await checkBotRunner(tx, current.workspaceId, fields.preferredRunnerId);
    if (fields.sandboxComputerId)
      await checkBotComputer(tx, current.workspaceId, fields.sandboxComputerId, current.id);
    if (Object.values(fields).every((field) => field === undefined)) return current;
    const [updated] = await tx
      .update(bots)
      .set(sanitizeBotFields(fields))
      .where(eq(bots.id, botId))
      .returning();
    if (!updated) throw new Error("Bot update did not return a row");
    return updated;
  });
  await realtime.changed(bot.workspaceId);
  return botDto(bot);
}

export async function deleteBot({ db, realtime }: BotServices, userId: string, botId: string) {
  const workspaceId = await db.transaction(async (tx) => {
    const bot = await ownedBot(tx, userId, botId, true);
    await tx.update(bots).set({ deletedAt: new Date() }).where(eq(bots.id, botId));
    return bot.workspaceId;
  });
  await realtime.changed(workspaceId);
}

export async function lockWorkspaceBot(tx: Tx, workspaceId: string, botId: string) {
  const [bot] = await tx
    .select()
    .from(bots)
    .where(and(eq(bots.workspaceId, workspaceId), eq(bots.id, botId), isNull(bots.deletedAt)))
    .for("no key update");
  return bot;
}

export async function botActivity(db: Db, userId: string, workspaceId: string) {
  await ownedWorkspace(db, userId, workspaceId);
  const [activeRuns, pending] = await Promise.all([
    db
      .select({
        id: runs.id,
        taskId: runs.taskId,
        projectId: tasks.projectId,
        botId: bots.id,
        status: runs.status,
        title: tasks.title,
      })
      .from(bots)
      .innerJoin(runs, eq(runs.botId, bots.id))
      .innerJoin(tasks, eq(tasks.id, runs.taskId))
      .where(and(eq(bots.workspaceId, workspaceId), notInArray(runs.status, terminalStates)))
      .orderBy(desc(runs.id)),
    db
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.workspaceId, workspaceId),
          eq(approvals.status, "pending"),
          or(eq(approvals.source, "run"), gt(approvals.expiresAt, new Date())),
        ),
      )
      .orderBy(desc(approvals.id)),
  ]);
  return { runs: activeRuns, approvals: pending };
}
