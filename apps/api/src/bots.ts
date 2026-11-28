import { isTerminal, prompt, runStatus, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, isNull, lt, notInArray, or } from "drizzle-orm";
import { ownedWorkspace } from "./access";
import { enqueueCloudTurn } from "./cloud-turns";
import type { Db, Tx } from "./db";
import {
  approvals,
  bots,
  messages,
  projects,
  runs,
  runners,
  runnerTokens,
  sandboxComputers,
  tasks,
  workspaces,
} from "./db/schema";
import { promptKnowledge } from "./memory";
import type { Realtime } from "./realtime";
import type { RunnerGateway } from "./runner-gateway";
import { insertRun } from "./runs";

const pageSize = 50;
const terminalStates = runStatus.options.filter(isTerminal);
type Bot = typeof bots.$inferSelect;
type CloudQueue = { wake(): void; steer(turnId: string, botId: string): Promise<void> };
export type BotServices = {
  db: Db;
  realtime: Realtime;
  gateway: RunnerGateway;
  cloud?: CloudQueue;
};
type BotDispatch = {
  run: typeof runs.$inferSelect | null;
  projectId: string | null;
  cloudTurn?: { id: string; botId: string; steer: boolean };
};

export function botDto({ deletedAt: _deletedAt, createdAt, ...row }: Bot) {
  return { ...row, createdAt: createdAt.toISOString() };
}

export function messageDto({ createdAt, ...row }: typeof messages.$inferSelect) {
  return { ...row, createdAt: createdAt.toISOString() };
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
    .orderBy(asc(bots.name), asc(bots.id));
  return rows.map(botDto);
}

async function botProject(db: Db | Tx, workspaceId: string, projectId: string) {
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
) {
  await ownedWorkspace(db, userId, input.workspaceId);
  if (input.runtimeMode === "cloud_pi" && !cloud) throw new ORPCError("SERVICE_UNAVAILABLE");
  if (input.defaultProjectId) await botProject(db, input.workspaceId, input.defaultProjectId);
  if (input.preferredRunnerId) await checkBotRunner(db, input.workspaceId, input.preferredRunnerId);
  if (input.sandboxComputerId)
    await checkBotComputer(db, input.workspaceId, input.sandboxComputerId);
  const [bot] = await db.insert(bots).values(sanitizeBotFields(input)).returning();
  if (!bot) throw new Error("Bot creation did not return a row");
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

export async function listMessages(
  db: Db,
  userId: string,
  { botId, before }: RpcInput["messages"]["list"],
) {
  await ownedBot(db, userId, botId);
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.botId, botId), before ? lt(messages.id, before) : undefined))
    .orderBy(desc(messages.id))
    .limit(pageSize);
  return rows.reverse().map(messageDto);
}

export async function addBotMessage(tx: Tx, values: typeof messages.$inferInsert) {
  const [message] = await tx.insert(messages).values(values).returning();
  if (!message) throw new Error("Bot message creation did not return a row");
  return message;
}

export async function addRunCard(
  tx: Tx,
  botId: string,
  runId: string,
  projectId: string,
  title: string,
) {
  await addBotMessage(tx, {
    botId,
    runId,
    projectId,
    content: title,
    kind: "run_card",
    role: "system",
  });
}

function sliceText(text: string, length: number) {
  const last = text.charCodeAt(length - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

async function taskPrompt(tx: Tx, bot: Bot, message: typeof messages.$inferSelect) {
  const current = `Current message:\n${message.content}`;
  const maxUnits = 32_000; // Rust's wire validator also counts UTF-16 code units.
  const role = `Bot instructions:\n${bot.rolePrompt}`;
  if (current.length + role.length + 2 >= maxUnits) {
    if (current.length + 2 >= maxUnits) return message.content;
    return `${sliceText(role, maxUnits - current.length - 2).trimEnd()}\n\n${current}`;
  }
  const knowledge = await promptKnowledge(tx, bot.workspaceId, bot.id);
  const knowledgeBudget = maxUnits - role.length - current.length - 4;
  // Add the complete labeled block or omit it when it would crowd out required prompt text.
  const reference =
    knowledge.length && knowledge.length <= knowledgeBudget ? `\n\n${knowledge}` : "";
  const prior = await tx
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(and(eq(messages.botId, bot.id), eq(messages.kind, "text"), lt(messages.id, message.id)))
    .orderBy(desc(messages.id))
    .limit(12);
  const historyPrefix = "\n\nEarlier messages:\n";
  const history: string[] = [];
  let budget =
    maxUnits - role.length - current.length - reference.length - historyPrefix.length - 2;
  for (const { role, content } of prior) {
    const entry = `${role}: ${content}`;
    if (entry.length + 1 > budget) break;
    history.push(entry);
    budget -= entry.length + 1;
  }
  const context = history.length ? historyPrefix + history.reverse().join("\n") : "";
  return `${role}${reference}${context}\n\n${current}`;
}

type DispatchInput = { content: string } & (
  | { source: "user" | "external" | "routine"; dispatch?: boolean; routineId?: never }
  | { source: "routine"; routineId: string; mode: "in_chat" | "alongside"; title: string }
);

/** The caller must own the transaction and lock the Bot before dispatching. */
export async function dispatchBotMessageInTransaction(
  tx: Tx,
  bot: Bot,
  input: DispatchInput,
): Promise<BotDispatch & { message: typeof messages.$inferSelect }> {
  const parsed = prompt.safeParse(Buffer.from(input.content.replaceAll("\0", "")).toString());
  if (!parsed.success) throw new ORPCError("BAD_REQUEST");
  const { data: content } = parsed;
  const routine = input.source === "routine" && input.routineId ? input : undefined;
  const alongside = routine?.mode === "alongside";
  const dispatch = input.routineId === undefined ? input.dispatch : true;
  const projectId = dispatch === false ? null : bot.defaultProjectId;
  if (!projectId && dispatch === true && bot.runtimeMode !== "cloud_pi")
    throw new ORPCError("BAD_REQUEST");
  if (projectId && routine) await botProject(tx, bot.workspaceId, projectId);
  const title = routine?.title ?? sliceText(content.replace(/\s+/g, " "), 200).trimEnd();
  let message = await addBotMessage(tx, {
    botId: bot.id,
    projectId,
    content: alongside ? title : content,
    role:
      input.source === "user" || (input.source === "external" && bot.runtimeMode === "cloud_pi")
        ? "user"
        : "system",
    kind: alongside
      ? "run_card"
      : input.source === "routine" && !routine
        ? "routine_report"
        : "text",
  });
  if (bot.runtimeMode === "cloud_pi") {
    await enqueueCloudTurn(tx, {
      id: message.id,
      botId: bot.id,
      workspaceId: bot.workspaceId,
      routineId: routine?.routineId,
      source: input.source,
      content,
      projectId,
      isolated: alongside,
    });
    return {
      message,
      run: null,
      projectId,
      cloudTurn: { id: message.id, botId: bot.id, steer: input.source === "user" && !projectId },
    };
  }
  if (!projectId) return { message, run: null, projectId };
  const [task] = await tx
    .insert(tasks)
    .values({ projectId, title, prompt: alongside ? content : await taskPrompt(tx, bot, message) })
    .returning();
  if (!task) throw new Error("Bot task creation did not return a row");
  const run = await insertRun(tx, {
    taskId: task.id,
    botId: bot.id,
    messageId: message.id,
    dispatchSource: input.source,
    routineId: routine?.routineId,
    sandboxComputerId: bot.sandboxComputerId,
    preferredRunnerId: bot.sandboxComputerId ? null : bot.preferredRunnerId,
    executor: bot.defaultExecutor,
    model: bot.defaultModel,
  });
  if (alongside) {
    await tx.update(messages).set({ runId: run.id }).where(eq(messages.id, message.id));
    message = { ...message, runId: run.id };
  } else await addRunCard(tx, bot.id, run.id, projectId, title);
  return { message, run, projectId };
}

export async function lockWorkspaceBot(tx: Tx, workspaceId: string, botId: string) {
  const [bot] = await tx
    .select()
    .from(bots)
    .where(and(eq(bots.workspaceId, workspaceId), eq(bots.id, botId), isNull(bots.deletedAt)))
    .for("no key update");
  return bot;
}

export async function publishBotDispatch(
  { realtime, gateway, cloud }: BotServices,
  workspaceId: string,
  { run, projectId, cloudTurn }: BotDispatch,
) {
  await realtime.changed(workspaceId, run?.id);
  if (projectId && run) await gateway.wakeRun(projectId, run);
  if (cloudTurn && cloud) {
    if (cloudTurn.steer) {
      await cloud
        .steer(cloudTurn.id, cloudTurn.botId)
        .catch(() => console.error("Cloud Bot steering failed"));
    }
    cloud.wake();
  }
}

async function sendMessage(
  services: BotServices,
  loadBot: (tx: Tx) => Promise<Bot>,
  input: DispatchInput,
) {
  const { workspaceId, ...result } = await services.db.transaction(async (tx) => {
    const bot = await loadBot(tx);
    return {
      workspaceId: bot.workspaceId,
      ...(await dispatchBotMessageInTransaction(tx, bot, input)),
    };
  });
  await publishBotDispatch(services, workspaceId, result);
  return { message: messageDto(result.message), runId: result.run?.id ?? null };
}

export function sendBotMessage(
  services: BotServices,
  userId: string,
  input: RpcInput["messages"]["send"],
) {
  return sendMessage(services, (tx) => ownedBot(tx, userId, input.botId, true), {
    ...input,
    source: "user",
  });
}

/** Internal entry point for authenticated workspace integrations. */
export function dispatchBotMessage(
  services: BotServices,
  input: {
    content: string;
    dispatch?: boolean;
    workspaceId: string;
    botId: string;
    source: "external" | "routine";
    beforeDispatch?: (tx: Tx) => Promise<void>;
  },
) {
  return sendMessage(
    services,
    async (tx) => {
      const bot = await lockWorkspaceBot(tx, input.workspaceId, input.botId);
      if (!bot) throw new ORPCError("NOT_FOUND");
      await input.beforeDispatch?.(tx);
      return bot;
    },
    input,
  );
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
      .where(and(eq(approvals.workspaceId, workspaceId), eq(approvals.status, "pending")))
      .orderBy(desc(approvals.id)),
  ]);
  return { runs: activeRuns, approvals: pending };
}
