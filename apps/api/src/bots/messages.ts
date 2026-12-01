import { log } from "../observability";
import { prompt, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, inArray, lt, lte } from "drizzle-orm";
import { enqueueCloudTurn } from "./cloud-turns";
import type { Db, Tx } from "@kipivo/db/factory";
import { cloudTurns, messages, projects, runs, tasks } from "@kipivo/db/schema";
import { promptKnowledge } from "./memory";
import { insertRun } from "../runs";
import { requireRunFlow } from "../runners/run-inputs";
import { validateAttachments } from "../storage/attachments";
import { botProject, lockWorkspaceBot, ownedBot, type Bot, type BotServices } from "./records";

const pageSize = 50;
type BotDispatch = {
  run: typeof runs.$inferSelect | null;
  projectId: string | null;
  cloudTurn?: { id: string; botId: string; steer: boolean };
};

export function messageDto({
  createdAt,
  ...row
}: typeof messages.$inferSelect & {
  cloudTurnStatus?: typeof cloudTurns.$inferSelect.status | null;
}) {
  return { ...row, createdAt: createdAt.toISOString() };
}

export async function listMessages(
  db: Db,
  userId: string,
  { botId, before, anchor }: RpcInput["messages"]["list"],
) {
  await ownedBot(db, userId, botId);
  const rows = await db
    .select({ message: messages, cloudTurnStatus: cloudTurns.status })
    .from(messages)
    .leftJoin(cloudTurns, eq(cloudTurns.id, messages.id))
    .where(
      and(
        eq(messages.botId, botId),
        before ? lt(messages.id, before) : anchor ? lte(messages.id, anchor) : undefined,
      ),
    )
    .orderBy(desc(messages.id))
    .limit(pageSize);
  return rows
    .reverse()
    .map(({ message, cloudTurnStatus }) => messageDto({ ...message, cloudTurnStatus }));
}

export async function getMessageTurn(
  db: Db,
  userId: string,
  { botId, messageId }: RpcInput["messages"]["turn"],
) {
  await ownedBot(db, userId, botId);
  const [turn] = await db
    .select({
      status: cloudTurns.status,
      reply: messages,
      approvalId: cloudTurns.approvalId,
      runId: cloudTurns.runId,
    })
    .from(cloudTurns)
    .leftJoin(messages, eq(messages.id, cloudTurns.replyId))
    .where(and(eq(cloudTurns.botId, botId), eq(cloudTurns.id, messageId)));
  if (!turn) throw new ORPCError("NOT_FOUND");
  return { ...turn, reply: turn.reply ? messageDto(turn.reply) : null };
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

type DispatchInput = {
  content: string;
  fileIds?: string[];
  executor?: string;
  model?: string;
  flowMode?: RpcInput["messages"]["send"]["flowMode"];
  profile?: string;
  projectId?: string;
  requiredLabels?: string[];
} & (
  | {
      source: "user" | "external" | "routine";
      dispatch?: boolean;
      routineId?: never;
      channelBindingId?: string;
    }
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
  await validateAttachments(tx, bot.workspaceId, input.fileIds);
  const routine = input.source === "routine" && input.routineId ? input : undefined;
  const alongside = routine?.mode === "alongside";
  const dispatch = input.routineId === undefined ? input.dispatch : true;
  if (input.projectId && dispatch === false) throw new ORPCError("BAD_REQUEST");
  if (input.requiredLabels?.length && bot.runtimeMode !== "runner_executor")
    throw new ORPCError("BAD_REQUEST");
  const projectId = dispatch === false ? null : (input.projectId ?? bot.defaultProjectId);
  if (!projectId && dispatch === true && bot.runtimeMode !== "cloud_pi")
    throw new ORPCError("BAD_REQUEST");
  if (projectId && (routine || input.projectId)) await botProject(tx, bot.workspaceId, projectId);
  const executor = input.executor ?? bot.defaultExecutor;
  const [project] = projectId
    ? await tx
        .select({ model: projects.defaultModel })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, bot.workspaceId)))
    : [];
  const model = input.model ?? project?.model ?? bot.defaultModel;
  if (executor.includes("\0") || model?.includes("\0")) throw new ORPCError("BAD_REQUEST");
  if (input.profile || (input.flowMode && input.flowMode !== "run")) {
    if (!projectId || bot.runtimeMode !== "runner_executor") throw new ORPCError("BAD_REQUEST");
    await requireRunFlow(tx, {
      projectId,
      executor,
      flowMode: input.flowMode,
      profile: input.profile,
      preferredRunnerId: bot.preferredRunnerId,
      sandboxComputerId: bot.sandboxComputerId,
    });
  }
  const describesRun = !!projectId || (bot.runtimeMode === "cloud_pi" && dispatch !== false);
  const title = routine?.title ?? sliceText(content.replace(/\s+/g, " "), 200).trimEnd();
  let message = await addBotMessage(tx, {
    botId: bot.id,
    projectId,
    content: alongside ? title : content,
    fileIds: input.fileIds,
    executor: describesRun ? executor : null,
    model: describesRun ? model : null,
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
      channelBindingId: "channelBindingId" in input ? input.channelBindingId : undefined,
      projectId,
      isolated: alongside,
      dispatchAllowed: dispatch !== false,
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
    .values({
      projectId,
      title,
      prompt: alongside ? content : await taskPrompt(tx, bot, message),
      fileIds: message.fileIds,
      requiredLabels: input.requiredLabels,
    })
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
    flowMode: input.flowMode,
    profile: input.profile,
    executor,
    model,
  });
  if (alongside) {
    await tx.update(messages).set({ runId: run.id }).where(eq(messages.id, message.id));
    message = { ...message, runId: run.id };
  } else await addRunCard(tx, bot.id, run.id, projectId, title);
  return { message, run, projectId };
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
        .catch(() => log("error", "cloud_steer_failed", { workspace_id: workspaceId }));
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
  return {
    message: messageDto({ ...result.message, cloudTurnStatus: result.cloudTurn ? "queued" : null }),
    runId: result.run?.id ?? null,
  };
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
    channelBindingId?: string;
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

export async function stopBotMessage(
  { db, cloud, realtime }: BotServices,
  userId: string,
  { botId, messageId }: RpcInput["messages"]["stop"],
) {
  const bot = await ownedBot(db, userId, botId);
  const [stopped] = await db
    .update(cloudTurns)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(cloudTurns.id, messageId),
        eq(cloudTurns.botId, bot.id),
        inArray(cloudTurns.status, ["queued", "running"]),
      ),
    )
    .returning({ id: cloudTurns.id });
  if (stopped) {
    await realtime.changed(bot.workspaceId);
    await cloud?.stop(stopped.id, bot.id);
  }
}
