import { expect, test } from "bun:test";
import type { Tx } from "@kipivo/db/factory";
import { approvals, cloudTurns, messages, notifications, runs } from "@kipivo/db/schema";
import { and, eq } from "drizzle-orm";
import type { BotRuntime } from "@kipivo/agent-runtime";
import { enqueueCloudTurn } from "../src/bots/cloud-turns";
import { addBotMessage } from "../src/bots/messages";
import { harness, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
type App = Awaited<ReturnType<typeof harness>>;
type Turn = typeof cloudTurns.$inferInsert;
type Scope = Pick<Turn, "botId" | "workspaceId">;

async function createBot(actor: Actor, name: string) {
  const bot = await actor.client.bots.create({
    workspaceId: actor.workspace.id,
    name,
    runtimeMode: "cloud_pi",
    defaultExecutor: "mock",
    rolePrompt: "Respond to the request.",
  });
  return { workspaceId: bot.workspaceId, botId: bot.id };
}

async function insertTurn(tx: Tx, scope: Scope, content: string, fields: Partial<Turn> = {}) {
  const source = fields.source ?? "user";
  const { id } = await addBotMessage(tx, {
    botId: scope.botId,
    role: source === "routine" ? "system" : "user",
    kind: "text",
    content,
  });
  await enqueueCloudTurn(tx, { id, ...scope, content, source, ...fields });
  return id;
}

function turnResult(app: App, id: string) {
  return waitFor(
    async () => {
      const [row] = await app.db
        .select({ turn: cloudTurns, reply: messages })
        .from(cloudTurns)
        .leftJoin(messages, eq(cloudTurns.replyId, messages.id))
        .where(eq(cloudTurns.id, id));
      return row!;
    },
    ({ turn }) => turn.status === "complete" || turn.status === "failed",
    `settled cloud turn ${id}`,
  );
}

test("interactive user and external turns run ahead of queued routines, preserving per-Bot serial order", async () => {
  const active = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const calls: string[] = [];
  const steered: string[] = [];
  const runtime: BotRuntime = {
    start(input) {
      calls.push(input.prompt);
      if (calls.length === 1) started.resolve();
      return {
        steer: (text) => !!steered.push(text),
        result: (calls.length === 1 ? active.promise : Promise.resolve()).then(() => ({
          text: "Done",
        })),
      };
    },
  };
  const app = await harness({ botRuntime: runtime });
  try {
    const actor = await scenario(app.url);
    const scope = await createBot(actor, "Serial queue");
    const first = await actor.client.messages.send({
      botId: scope.botId,
      content: "Active user turn",
    });
    await started.promise;
    const [routine, ...queued] = await app.db.transaction(async (tx) => [
      await insertTurn(tx, scope, "First routine", { source: "routine" }),
      await insertTurn(tx, scope, "New user turn"),
      await insertTurn(tx, scope, "External turn", { source: "external" }),
      await insertTurn(tx, scope, "Second routine", { source: "routine" }),
    ]);
    const peer = await app.startPeer();
    await app.botServices.cloud!.steer(routine, scope.botId);
    expect(steered).toEqual([]);
    expect(calls).toEqual(["Active user turn"]);
    active.resolve();
    peer.botServices.cloud!.wake();
    const results = await Promise.all(
      [first.message.id, routine, ...queued].map((id) => turnResult(app, id)),
    );
    expect(results.map(({ turn }) => turn.status)).toEqual(Array(5).fill("complete"));
    expect(calls).toEqual([
      "Active user turn",
      "New user turn",
      "External turn",
      "First routine",
      "Second routine",
    ]);
  } finally {
    active.resolve();
    await app.close();
  }
});

test("stale side effects settle without replay, while a turn without dispatch retries with a clean reply", async () => {
  const calls: string[] = [];
  const replyAtStart: string[] = [];
  const runtime: BotRuntime = {
    start(input) {
      calls.push(input.turnId);
      return {
        steer: () => false,
        result: (async () => {
          const [row] = await app.db
            .select({ content: messages.content })
            .from(cloudTurns)
            .innerJoin(messages, eq(cloudTurns.replyId, messages.id))
            .where(eq(cloudTurns.id, input.turnId));
          replyAtStart.push(row!.content);
          return { text: "Recovered response" };
        })(),
      };
    },
  };
  const app = await harness({ botRuntime: runtime });
  try {
    const actor = await scenario(app.url);
    const [runScope, approvalScope, retryScope] = await Promise.all([
      createBot(actor, "Run recovery"),
      createBot(actor, "Approval recovery"),
      createBot(actor, "Replay recovery"),
    ]);
    const stale = {
      status: "running" as const,
      startedAt: new Date(0),
      claimId: Bun.randomUUIDv7(),
    };
    const originalReply = "  A background Run was queued.\nProgress survives recovery.  ";
    const seeded = await app.db.transaction(async (tx) => {
      const [run] = await tx
        .insert(runs)
        .values({ taskId: actor.task.id, botId: runScope.botId, executor: "mock" })
        .returning();
      const [approval] = await tx
        .insert(approvals)
        .values({
          ...approvalScope,
          kind: "external_action",
          payload: { target: { kind: "tool", value: "bot.run.dispatch" } },
        })
        .returning();
      const reply = (scope: Scope, content: string) =>
        addBotMessage(tx, { botId: scope.botId, role: "assistant", kind: "text", content });
      const runReply = await reply(runScope, originalReply);
      const approvalReply = await reply(approvalScope, " ");
      const retryReply = await reply(retryScope, "Partial draft to clear");
      return {
        run: await insertTurn(tx, runScope, "Trigger Run", {
          ...stale,
          replyId: runReply.id,
          runId: run!.id,
        }),
        approval: await insertTurn(tx, approvalScope, "Trigger approval", {
          ...stale,
          replyId: approvalReply.id,
          approvalId: approval!.id,
        }),
        retried: await insertTurn(tx, retryScope, "Try again", {
          ...stale,
          replyId: retryReply.id,
        }),
        replyIds: [runReply.id, approvalReply.id, retryReply.id],
      };
    });
    await app.startPeer();
    app.botServices.cloud!.wake();
    const [completed, interrupted, retried] = await Promise.all([
      turnResult(app, seeded.run),
      turnResult(app, seeded.approval),
      turnResult(app, seeded.retried),
    ]);
    expect(completed).toMatchObject({
      turn: { status: "complete" },
      reply: { id: seeded.replyIds[0], content: originalReply },
    });
    expect(interrupted).toMatchObject({
      turn: { status: "failed" },
      reply: {
        id: seeded.replyIds[1],
        content:
          "This turn was interrupted after initiating an approval request. It was not retried to avoid duplicate actions.",
      },
    });
    expect(retried).toMatchObject({
      turn: { status: "complete" },
      reply: { id: seeded.replyIds[2], content: "Recovered response" },
    });
    expect(replyAtStart).toEqual([""]);
    expect(calls).toEqual([seeded.retried]);
    expect(await app.db.select().from(runs)).toHaveLength(1);
    expect(await app.db.select().from(approvals)).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test("an exhausted daily workspace budget settles queued routines without a push or blocking user turns", async () => {
  const calls: string[] = [];
  const app = await harness({
    botRuntime: {
      start(input) {
        calls.push(input.prompt);
        return { steer: () => false, result: Promise.resolve({ text: "Interactive response" }) };
      },
    },
  });
  const { redis } = app.botServices.realtime;
  let key: string | undefined;
  try {
    const actor = await scenario(app.url);
    const scope = await createBot(actor, "Daily budget");
    const day = new Date().toISOString().slice(0, 10);
    key = `kipivo:cloud:budget:${app.databaseName}:${scope.workspaceId}:${day}`;
    await redis.send("SET", [key, "1", "EX", "60"]);
    const [routine, user] = await app.db.transaction(async (tx) => [
      await insertTurn(tx, scope, "Scheduled background work", {
        source: "routine",
        isolated: true,
      }),
      await insertTurn(tx, scope, "User request"),
    ]);
    app.botServices.cloud!.wake();
    const [skipped, interactive] = await Promise.all([
      turnResult(app, routine!),
      turnResult(app, user!),
    ]);
    expect(skipped).toMatchObject({
      turn: { status: "failed" },
      reply: { failureCode: "spending_limit_reached", kind: "routine_report" },
    });
    expect(interactive).toMatchObject({
      turn: { status: "complete" },
      reply: { content: "Interactive response" },
    });
    expect(calls).toEqual(["User request"]);
    expect(await redis.get(key)).toBe("1");
    expect(
      await app.db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.workspaceId, scope.workspaceId),
            eq(notifications.kind, "budget_alert"),
          ),
        ),
    ).toEqual([]);
  } finally {
    if (key) await redis.del(key);
    await app.close();
  }
});
