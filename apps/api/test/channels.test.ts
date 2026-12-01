import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { decideApproval, expireDueApprovals, openMergeApproval } from "../src/bots/bot-approvals";
import { createChannelGateway } from "../src/channels";
import { user } from "@kipivo/db/schema/auth";
import {
  approvals,
  artifacts,
  bots,
  channelLinkChallenges,
  channelOutbox,
  channelUpdateReceipts,
  messages,
  projects,
  runners,
  runnerTokens,
  runs,
  tasks,
  workspaceMembers,
  workspaces,
} from "@kipivo/db/schema";
import { recordRunnerMessage } from "../src/runners/runner-messages";
import { harness, login } from "./harness";

const secret = "fixture-webhook-secret";
let nextChatId = -1000000000391;
const actorId = 3059000000001;
const headSha = "a".repeat(40);

function telegramFixture() {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let nextMessageId = 100;
  let failNextSend = false;
  const transport = (async (url, init) => {
    const endpoint = new URL(String(url));
    expect(endpoint.origin).toBe("https://api.telegram.org");
    const body = JSON.parse(String(init?.body));
    const method = endpoint.pathname.split("/").pop()!;
    calls.push({ method, body });
    if (method === "sendMessage" && failNextSend) {
      failNextSend = false;
      return Response.json({ ok: false, error_code: 503 }, { status: 503 });
    }
    return Response.json({
      ok: true,
      result: method === "sendMessage" ? { message_id: ++nextMessageId } : true,
    });
  }) as typeof fetch;
  return {
    calls,
    transport,
    failNextSend: () => {
      failNextSend = true;
    },
    answer: () => calls.filter((call) => call.method === "answerCallbackQuery").at(-1)?.body.text,
    sends: () => calls.filter((call) => call.method === "sendMessage"),
    edits: () => calls.filter((call) => call.method === "editMessageText"),
  };
}

let server: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  server = await harness();
});
afterAll(async () => {
  await server?.close();
});

let nextUpdate = 0;
function chat(id: number) {
  return { id, type: id < 0 ? "supergroup" : "private", title: "Kipivo Team" };
}

async function setup() {
  const { db, botServices } = server;
  const chatId = nextChatId--;
  function incoming(text: string, from = actorId, telegramChat = chatId) {
    return {
      update_id: ++nextUpdate,
      message: { chat: chat(telegramChat), from: { id: from, is_bot: false }, text },
    };
  }
  function callback(
    approvalId: string,
    messageId: number,
    decision = "approve",
    from = actorId,
    telegramChat = chatId,
  ) {
    const updateId = ++nextUpdate;
    return {
      update_id: updateId,
      callback_query: {
        id: `callback-${updateId}`,
        from: { id: from, is_bot: false },
        message: { chat: chat(telegramChat), message_id: messageId },
        data: `ka:${decision}:${approvalId}`,
      },
    };
  }

  const fixture = telegramFixture();
  const options = {
    telegramBotToken: "1234:fixture-token",
    telegramWebhookSecret: secret,
    fetch: fixture.transport,
  };
  const gateway = createChannelGateway(botServices, options);
  const peer = createChannelGateway(botServices, options);
  const ownerId = Bun.randomUUIDv7();
  const strangerId = Bun.randomUUIDv7();
  const { workspace, bot, project, otherBot } = await db.transaction(async (tx) => {
    const now = new Date();
    await tx.insert(user).values(
      [ownerId, strangerId].map((id) => ({
        id,
        name: "Fixture user",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const [workspace] = await tx
      .insert(workspaces)
      .values({ ownerId, name: "Fixture Workspace" })
      .returning();
    await tx
      .insert(workspaceMembers)
      .values({ workspaceId: workspace!.id, userId: ownerId, role: "owner" });
    const [project] = await tx
      .insert(projects)
      .values({
        workspaceId: workspace!.id,
        name: "Fixture Project",
        repoUrl: "https://example.test/repo.git",
        defaultBranch: "main",
      })
      .returning();
    const [bot, otherBot] = await tx
      .insert(bots)
      .values(
        ["Kipivo Bot", "Unlinked Bot"].map((name) => ({
          workspaceId: workspace!.id,
          name,
          rolePrompt: "Fixture prompt",
          defaultExecutor: "mock",
          defaultProjectId: project!.id,
        })),
      )
      .returning();
    return { workspace: workspace!, bot: bot!, project: project!, otherBot: otherBot! };
  });
  const link = async () => {
    const { code } = await gateway.bind(ownerId, { botId: bot.id });
    await webhook(incoming(`/kipivo_link ${code}`));
    const [binding] = await gateway.list(ownerId, { botId: bot.id });
    expect(binding).toBeDefined();
    return binding!;
  };
  function webhook(update: object, token: string | null = secret, via = gateway) {
    return via.webhook(
      new Request("https://kipivo.example.test/channels/telegram/webhook", {
        method: "POST",
        headers: token === null ? {} : { "X-Telegram-Bot-Api-Secret-Token": token },
        body: JSON.stringify(update),
      }),
    );
  }
  const newApproval = async (truncated = false, botId = bot.id) =>
    db.transaction(async (tx) => {
      const [task] = await tx
        .insert(tasks)
        .values({ projectId: project.id, title: "Fixture task", prompt: "Fixture task" })
        .returning();
      const [run] = await tx
        .insert(runs)
        .values({
          taskId: task!.id,
          botId,
          executor: "mock",
          status: "awaiting_review",
          headSha,
          dispatchSource: "external",
        })
        .returning();
      await tx
        .insert(artifacts)
        .values({ runId: run!.id, kind: "diff", content: "Fixture diff", truncated });
      return (await openMergeApproval(tx, {
        run: run!,
        projectId: project.id,
        workspaceId: workspace.id,
      }))!;
    });
  const status = async (approvalId: string) =>
    (
      await db
        .select({ status: approvals.status })
        .from(approvals)
        .where(eq(approvals.id, approvalId))
    )[0]?.status;
  const cardId = async (bindingId: string, approvalId: string) => {
    const [row] = await db
      .select({ id: channelOutbox.sentMessageId })
      .from(channelOutbox)
      .where(
        and(
          eq(channelOutbox.bindingId, bindingId),
          eq(channelOutbox.eventKey, `approval:${approvalId}:pending`),
        ),
      );
    return Number(row?.id);
  };
  return {
    fixture,
    chatId,
    incoming,
    callback,
    gateway,
    peer,
    ownerId,
    strangerId,
    workspace,
    project,
    bot,
    otherBot,
    link,
    webhook,
    newApproval,
    status,
    cardId,
  };
}

describe("M8 Telegram channel", () => {
  test("authenticates the webhook, consumes owner-issued codes once, and serializes duplicate dispatches", async () => {
    const { db } = server;
    const { fixture, gateway, peer, ownerId, strangerId, bot, webhook, incoming, chatId } =
      await setup();
    await expect(gateway.bind(strangerId, { botId: bot.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const { code, expiresAt } = await gateway.bind(ownerId, { botId: bot.id });
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
    const request = incoming(`/kipivo_link ${code}`);
    expect((await webhook(request, null)).status).toBe(401);
    expect((await webhook(request, `${secret}x`)).status).toBe(401);
    expect(fixture.calls).toHaveLength(0);
    expect((await db.select().from(channelLinkChallenges))[0]?.codeHash).not.toBe(code);
    expect((await webhook(request)).status).toBe(200);
    await webhook(request);
    await webhook(incoming(`/kipivo_link ${code}`, actorId + 1, chatId - 1));
    const [binding] = await gateway.list(ownerId, { botId: bot.id });
    expect(binding).toMatchObject({
      provider: "telegram",
      chatId: String(chatId),
      label: "Kipivo Team",
    });
    expect(fixture.sends().map((call) => call.body.text)).toEqual([
      expect.stringContaining("Bot linked"),
      expect.stringContaining("invalid or expired"),
    ]);
    await expect(gateway.unbind(strangerId, { bindingId: binding!.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const expired = await gateway.bind(ownerId, { botId: bot.id });
    await db.update(channelLinkChallenges).set({ expiresAt: new Date(0) });
    await webhook(incoming(`/kipivo_link ${expired.code}`, actorId, chatId - 1));
    expect(await gateway.list(ownerId, { botId: bot.id })).toHaveLength(1);
    await webhook(incoming("Unlinked actor", actorId + 1));
    const prompt = incoming("Summarize the workspace");
    const outcomes = await Promise.all([
      webhook(prompt),
      webhook(prompt, secret, peer),
      webhook(prompt),
    ]);
    expect(outcomes.map((response) => response.status)).toEqual([200, 200, 200]);
    const botMessages = await db.select().from(messages).where(eq(messages.botId, bot.id));
    const botRuns = await db.select().from(runs).where(eq(runs.botId, bot.id));
    expect(botMessages.filter((row) => row.kind === "text").map((row) => row.content)).toEqual([
      "Summarize the workspace",
    ]);
    expect(botRuns.map((run) => run.dispatchSource)).toEqual(["external"]);
    expect(
      (
        await db
          .select()
          .from(channelUpdateReceipts)
          .where(eq(channelUpdateReceipts.updateId, String(prompt.update_id)))
      ).length,
    ).toBe(1);
    await gateway.unbind(ownerId, { bindingId: binding!.id });
    await webhook(incoming("After unlink"));
    expect(await db.select().from(runs).where(eq(runs.botId, bot.id))).toHaveLength(1);
  });

  test("authorizes approval only for its linked actor, Bot, chat, and original message", async () => {
    const {
      fixture,
      gateway,
      peer,
      otherBot,
      link,
      webhook,
      newApproval,
      status,
      cardId,
      ownerId,
      callback,
      chatId,
    } = await setup();
    const binding = await link();
    const approval = await newApproval();
    const unrelated = await newApproval(false, otherBot.id);
    await Promise.all([gateway.flush(), peer.flush()]);
    const messageId = await cardId(binding.id, approval.id);
    expect(messageId).toBeGreaterThan(0);
    expect(fixture.sends().filter((call) => call.body.reply_markup)).toHaveLength(1);
    expect(fixture.sends().at(-1)?.body.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: "Approve", callback_data: `ka:approve:${approval.id}` },
          { text: "Reject", callback_data: `ka:reject:${approval.id}` },
        ],
      ],
    });
    for (const update of [
      callback(approval.id, messageId, "approve", actorId + 1),
      callback(approval.id, messageId, "approve", actorId, chatId - 1),
      callback(approval.id, messageId + 1),
      callback(unrelated.id, messageId),
    ]) {
      await webhook(update);
      expect(fixture.answer()).toContain("unavailable");
    }
    expect(await status(approval.id)).toBe("pending");
    expect(await status(unrelated.id)).toBe("pending");
    const approvalClick = callback(approval.id, messageId);
    await Promise.all([webhook(approvalClick), webhook(approvalClick, secret, peer)]);
    await Promise.all([gateway.flush(), peer.flush()]);
    expect(await status(approval.id)).toBe("approved");
    expect(fixture.answer()).toBe("Approval approved.");
    expect(fixture.edits()).toHaveLength(1);
    expect(fixture.edits()[0]?.body).toMatchObject({
      message_id: messageId,
      text: expect.stringContaining("approval approved"),
      reply_markup: { inline_keyboard: [] },
    });
    await webhook(callback(approval.id, messageId, "reject"));
    expect(fixture.answer()).toBe("Approval approved.");
    expect(await status(approval.id)).toBe("approved");
    await gateway.unbind(ownerId, { bindingId: binding.id });
    await link();
    await webhook(approvalClick);
    expect(fixture.answer()).toContain("unavailable");
  });

  test("directs truncated approvals to Kipivo and synchronizes external decisions and expiry", async () => {
    const { db, botServices } = server;
    const { fixture, gateway, ownerId, link, webhook, newApproval, status, cardId, callback } =
      await setup();
    const binding = await link();
    const truncated = await newApproval(true);
    await gateway.flush();
    const truncatedCard = await cardId(binding.id, truncated.id);
    expect(fixture.sends().at(-1)?.body.reply_markup).toEqual({
      inline_keyboard: [[{ text: "Reject", callback_data: `ka:reject:${truncated.id}` }]],
    });
    const click = callback(truncated.id, truncatedCard);
    await webhook(click);
    expect(fixture.answer()).toContain("truncated");
    expect(await status(truncated.id)).toBe("pending");
    await decideApproval(botServices, ownerId, { approvalId: truncated.id, decision: "reject" });
    await gateway.flush();
    await webhook(click);
    expect(fixture.answer()).toBe("Approval rejected.");
    expect(fixture.edits().at(-1)?.body.text).toContain("approval rejected");
    const expired = await newApproval();
    await gateway.flush();
    const expiredCard = await cardId(binding.id, expired.id);
    await db
      .update(approvals)
      .set({ expiresAt: new Date(0) })
      .where(eq(approvals.id, expired.id));
    await expireDueApprovals(db);
    await gateway.flush();
    await webhook(callback(expired.id, expiredCard));
    expect(fixture.answer()).toBe("Approval expired.");
    expect(fixture.edits().at(-1)?.body.text).toContain("approval expired");
    await gateway.unbind(ownerId, { bindingId: binding.id });
  });

  test("publishes a committed runner summary once and retries transient Telegram failures", async () => {
    const { db, botServices } = server;
    const { fixture, gateway, ownerId, bot, workspace, project, link } = await setup();
    const binding = await link();
    const connectionId = Bun.randomUUIDv7();
    const { runnerId, runId } = await db.transaction(async (tx) => {
      const [runner] = await tx
        .insert(runners)
        .values({ workspaceId: workspace.id, name: "Fixture runner", connectionId })
        .returning();
      await tx
        .insert(runnerTokens)
        .values({ runnerId: runner!.id, tokenHash: connectionId, tokenPrefix: "fixture" });
      const [task] = await tx
        .insert(tasks)
        .values({ projectId: project.id, title: "Fixture", prompt: "Fixture" })
        .returning();
      const [run] = await tx
        .insert(runs)
        .values({
          taskId: task!.id,
          botId: bot.id,
          executor: "mock",
          status: "running",
          runnerId: runner!.id,
          dispatchSource: "external",
        })
        .returning();
      return { runnerId: runner!.id, runId: run!.id };
    });
    const summary = "Run summary sent to both chats.";
    const record = () =>
      recordRunnerMessage(
        db,
        botServices.realtime,
        { id: connectionId, runnerId, approvalRequests: true },
        {
          type: "run.finished",
          run_id: runId,
          outcome: "error",
          head_sha: null,
          summary,
          error_code: "executor_failed",
        },
        () => {},
      );
    expect((await record()).changed).toBe(true);
    expect((await record()).changed).toBe(false);
    fixture.failNextSend();
    await gateway.flush();
    await gateway.flush();
    await gateway.flush();
    expect(fixture.sends().filter((call) => call.body.text === summary)).toHaveLength(2);
    const [reply] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.runId, runId), eq(messages.kind, "text")));
    expect(reply?.content).toBe(summary);
    const rows = await db
      .select()
      .from(channelOutbox)
      .where(eq(channelOutbox.bindingId, binding.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventKey: `reply:${reply?.id}`,
      deliveredAt: expect.any(Date),
    });
    await gateway.unbind(ownerId, { bindingId: binding.id });
  });
});

test("creates the Telegram link through the real oRPC proxy and unlinks the resulting chat", async () => {
  const fixture = telegramFixture();
  const app = await harness({
    telegram: {
      telegramBotToken: "123456:fixture-token",
      telegramWebhookSecret: secret,
      fetch: fixture.transport,
    },
  });
  try {
    const owner = await login(app.url);
    const bot = await owner.client.bots.create({
      workspaceId: owner.workspace.id,
      name: "Linked Bot",
      rolePrompt: "Handle mock requests.",
      defaultExecutor: "mock",
    });
    const link = await owner.client.channels.createLink({ botId: bot.id });
    expect(link.code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const telegramChat = nextChatId--;
    const response = await fetch(new URL("/channels/telegram/webhook", app.url), {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
      body: JSON.stringify({
        update_id: ++nextUpdate,
        message: {
          chat: chat(telegramChat),
          from: { id: actorId, is_bot: false },
          text: `/kipivo_link ${link.code}`,
        },
      }),
    });
    expect(response.status).toBe(200);
    const bindings = await owner.client.channels.list({ botId: bot.id });
    expect(bindings).toMatchObject([{ chatId: String(telegramChat), provider: "telegram" }]);
    await owner.client.channels.unbind({ bindingId: bindings[0]!.id });
    expect(await owner.client.channels.list({ botId: bot.id })).toEqual([]);
  } finally {
    await app.close();
  }
});
