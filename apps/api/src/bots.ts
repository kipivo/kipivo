import { isTerminal, prompt, runStatus, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, isNull, lt, notInArray } from "drizzle-orm";
import { ownedWorkspace } from "./access";
import type { Db, Tx } from "./db";
import { approvals, bots, messages, projects, runs, tasks, workspaces } from "./db/schema";
import type { Realtime } from "./realtime";
import type { RunnerGateway } from "./runner-gateway";
import { insertRun } from "./runs";

const pageSize = 50;
const terminalStates = runStatus.options.filter(isTerminal);
type Bot = typeof bots.$inferSelect;
export type BotServices = { db: Db; realtime: Realtime; gateway: RunnerGateway };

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
  { db, realtime }: BotServices,
  userId: string,
  input: RpcInput["bots"]["create"],
) {
  await ownedWorkspace(db, userId, input.workspaceId);
  if (input.defaultProjectId) await botProject(db, input.workspaceId, input.defaultProjectId);
  const [bot] = await db.insert(bots).values(sanitizeBotFields(input)).returning();
  if (!bot) throw new Error("Bot creation did not return a row");
  await realtime.changed(bot.workspaceId);
  return botDto(bot);
}

export async function updateBot(
  { db, realtime }: BotServices,
  userId: string,
  { botId, ...fields }: RpcInput["bots"]["update"],
) {
  const bot = await db.transaction(async (tx) => {
    const current = await ownedBot(tx, userId, botId, true);
    if (fields.defaultProjectId) await botProject(tx, current.workspaceId, fields.defaultProjectId);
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
  const prior = await tx
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(and(eq(messages.botId, bot.id), eq(messages.kind, "text"), lt(messages.id, message.id)))
    .orderBy(desc(messages.id))
    .limit(12);
  const historyPrefix = "\n\nEarlier messages:\n";
  const history: string[] = [];
  let budget = maxUnits - role.length - current.length - historyPrefix.length - 2;
  for (const { role, content } of prior) {
    const entry = `${role}: ${content}`;
    if (entry.length + 1 > budget) break;
    history.push(entry);
    budget -= entry.length + 1;
  }
  const context = history.length ? historyPrefix + history.reverse().join("\n") : "";
  return `${role}${context}\n\n${current}`;
}

type DispatchInput = {
  content: string;
  dispatch?: boolean;
  source: NonNullable<typeof runs.$inferInsert.dispatchSource>;
};

async function dispatchMessage(tx: Tx, bot: Bot, input: DispatchInput) {
  const parsed = prompt.safeParse(Buffer.from(input.content.replaceAll("\0", "")).toString());
  if (!parsed.success) throw new ORPCError("BAD_REQUEST");
  const content = parsed.data;
  const projectId = input.dispatch === false ? null : bot.defaultProjectId;
  if (!projectId && input.dispatch === true) throw new ORPCError("BAD_REQUEST");
  const message = await addBotMessage(tx, {
    botId: bot.id,
    projectId,
    content,
    role: input.source === "user" ? "user" : "system",
    kind: input.source === "routine" ? "routine_report" : "text",
  });
  if (!projectId) return { message, run: null, projectId };
  const title = sliceText(content.replace(/\s+/g, " "), 200).trimEnd();
  const [task] = await tx
    .insert(tasks)
    .values({ projectId, title, prompt: await taskPrompt(tx, bot, message) })
    .returning();
  if (!task) throw new Error("Bot task creation did not return a row");
  const run = await insertRun(tx, {
    taskId: task.id,
    botId: bot.id,
    messageId: message.id,
    dispatchSource: input.source,
    executor: bot.defaultExecutor,
    model: bot.defaultModel,
  });
  await addRunCard(tx, bot.id, run.id, projectId, title);
  return { message, run, projectId };
}

async function sendMessage(
  { db, realtime, gateway }: BotServices,
  loadBot: (tx: Tx) => Promise<Bot>,
  input: DispatchInput,
) {
  const { workspaceId, message, run, projectId } = await db.transaction(async (tx) => {
    const bot = await loadBot(tx);
    return { workspaceId: bot.workspaceId, ...(await dispatchMessage(tx, bot, input)) };
  });
  await realtime.changed(workspaceId, run?.id);
  if (projectId && run) await gateway.wakeProject(projectId, run.executor);
  return { message: messageDto(message), runId: run?.id ?? null };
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

/** Internal entry point for authenticated workspace integrations and scheduled routines. */
export function dispatchBotMessage(
  services: BotServices,
  input: Omit<DispatchInput, "source"> & {
    workspaceId: string;
    botId: string;
    source: "external" | "routine";
  },
) {
  return sendMessage(
    services,
    async (tx) => {
      const [bot] = await tx
        .select()
        .from(bots)
        .where(
          and(
            eq(bots.workspaceId, input.workspaceId),
            eq(bots.id, input.botId),
            isNull(bots.deletedAt),
          ),
        )
        .for("no key update");
      if (!bot) throw new ORPCError("NOT_FOUND");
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
