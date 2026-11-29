import { expect, test } from "bun:test";
import { routineReportPushData } from "@kipivo/protocol";
import { RedisClient } from "bun";
import { eq, sql } from "drizzle-orm";
import { messages, routines, runs, tasks } from "../src/db/schema";
import { nextRoutineOccurrence, planRoutine } from "../src/routines/routine-schedule";
import {
  dispatchDueRoutines,
  routineLeaseKey,
  runRoutineSchedulerPass,
} from "../src/routines/routine-scheduler";
import { FixtureRunner, harness, scenario, waitFor } from "./harness";

type Actor = Awaited<ReturnType<typeof scenario>>;
const before = new Date("2090-01-02T10:00:00.000Z");
const slot = new Date("2090-01-02T10:15:00.000Z");
const after = new Date("2090-01-02T10:15:10.000Z");
const definition = {
  name: "Weekly review",
  cron: "15 * * * *",
  timezone: "UTC",
  prompt: "Review current changes",
  mode: "alongside",
} as const;

function createBot(actor: Actor) {
  return actor.client.bots.create({
    workspaceId: actor.workspace.id,
    name: "Routine bot",
    rolePrompt: "Bot role instructions",
    defaultProjectId: actor.project.id,
    defaultExecutor: "mock",
    approvalMode: "ask",
  });
}

test("planning handles IANA offsets, DST shifts, validation, and inclusive endsAt", () => {
  const schedule = { cron: "30 2 * * *", timezone: "America/New_York", endsAt: null };
  for (const [start, expected] of [
    ["2026-03-07T07:31:00.000Z", "2026-03-08T07:30:00.000Z"],
    ["2026-03-08T07:31:00.000Z", "2026-03-09T06:30:00.000Z"],
    ["2026-10-31T06:31:00.000Z", "2026-11-01T07:30:00.000Z"],
  ]) {
    expect(nextRoutineOccurrence(schedule, new Date(start!)).toISOString()).toBe(expected!);
  }
  const bounded = { ...definition, endsAt: slot };
  expect(planRoutine(bounded, before)).toEqual(slot);
  expect(planRoutine(bounded, slot)).toBeNull();
  for (const invalid of [
    { cron: "0 0 0 * * *" },
    { cron: "65 * * * *" },
    { cron: "H * * * *" },
    { timezone: "Mars/Olympus" },
  ])
    expect(() => planRoutine({ ...bounded, ...invalid }, before)).toThrow(/Invalid Routine/);
});

test("Routine CRUD is workspace scoped and preserves historical schedules when removed", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const other = await scenario(app.url);
    const bot = await createBot(actor);
    const created = await actor.client.routines.create({ ...definition, botId: bot.id });
    expect(created).toMatchObject({
      workspaceId: actor.workspace.id,
      botId: bot.id,
      lastRunAt: null,
      enabled: true,
    });
    expect(new Date(created.nextRunAt!).getUTCMinutes()).toBe(15);
    expect(await actor.client.routines.list({ botId: bot.id })).toEqual([created]);
    for (const request of [
      () => other.client.routines.list({ botId: bot.id }),
      () => other.client.routines.create({ ...definition, botId: bot.id }),
      () => other.client.routines.update({ routineId: created.id, prompt: "Other workspace" }),
      () => other.client.routines.remove({ routineId: created.id }),
    ])
      await expect(request()).rejects.toMatchObject({ code: "NOT_FOUND" });
    const renamed = await actor.client.routines.update({ routineId: created.id, name: "Rename" });
    expect(renamed.nextRunAt).toBe(created.nextRunAt);
    const disabled = await actor.client.routines.update({ routineId: created.id, enabled: false });
    expect(disabled).toMatchObject({ enabled: false, nextRunAt: null });
    const enabled = await actor.client.routines.update({ routineId: created.id, enabled: true });
    expect(enabled.nextRunAt).not.toBeNull();
    expect(await actor.client.routines.remove({ routineId: created.id })).toEqual({});
    expect(await actor.client.routines.list({ botId: bot.id })).toEqual([]);
    const [row] = await app.db.select().from(routines).where(eq(routines.id, created.id));
    expect(row).toMatchObject({ deletedAt: expect.any(Date), enabled: false });
  } finally {
    await app.close();
  }
});

test("Redis ownership and database fencing dispatch once and close the last slot atomically", async () => {
  const app = await harness();
  const redisA = new RedisClient(app.redisUrl);
  const redisB = new RedisClient(app.redisUrl);
  try {
    const actor = await scenario(app.url);
    const peer = await app.startPeer();
    const bot = await createBot(actor);
    const routine = await actor.client.routines.create({
      ...definition,
      botId: bot.id,
      endsAt: slot.toISOString(),
    });
    const empty = await actor.client.routines.create({
      ...definition,
      botId: bot.id,
      name: "Empty window",
      endsAt: slot.toISOString(),
      cron: "0 0 1 1 *",
    });
    // Use an absolute test clock so tests never race the live scheduler timer.
    await app.db.update(routines).set({ nextRunAt: slot }).where(eq(routines.id, routine.id));
    await app.db.update(routines).set({ nextRunAt: null }).where(eq(routines.id, empty.id));
    const database = app.databaseName;
    const key = routineLeaseKey(database);
    await redisA.send("SET", [key, "other-instance", "PX", "10000"]);
    expect(
      await runRoutineSchedulerPass(peer.botServices, { redis: redisB, database }, after),
    ).toEqual([]);
    expect(await redisA.get(key)).toBe("other-instance");
    await redisA.del(key);
    await app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(832281, 2)`);
      expect(await dispatchDueRoutines(peer.botServices, after)).toEqual([]);
    });
    const results = await Promise.all([
      runRoutineSchedulerPass(app.botServices, { redis: redisA, database }, after),
      runRoutineSchedulerPass(peer.botServices, { redis: redisB, database }, after),
      dispatchDueRoutines(peer.botServices, after), // Lease expiry leaves the database fence in force.
    ]);
    const [runId] = results.flat();
    expect(results.flat()).toHaveLength(1);
    expect(await dispatchDueRoutines(app.botServices, after)).toEqual([]);
    const scheduled = await actor.client.routines.list({ botId: bot.id });
    expect(scheduled).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: routine.id,
          enabled: false,
          nextRunAt: null,
          lastRunAt: after.toISOString(),
        }),
        expect.objectContaining({ id: empty.id, enabled: false, nextRunAt: null, lastRunAt: null }),
      ]),
    );
    const stored = await app.db.select().from(runs).where(eq(runs.routineId, routine.id));
    expect(stored).toMatchObject([{ id: runId, botId: bot.id, dispatchSource: "routine" }]);
    const conversation = await actor.client.messages.list({ botId: bot.id });
    expect(conversation.filter((message) => message.content.includes("has ended"))).toHaveLength(2);
    expect(conversation.filter(({ kind }) => kind === "run_card")).toMatchObject([{ runId }]);
    expect(conversation.filter(({ kind }) => kind === "routine_report")).toEqual([]);
  } finally {
    redisA.close();
    redisB.close();
    await app.close();
  }
});

test("in_chat reuses conversation and memory while alongside runs an independent prompt", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const bot = await createBot(actor);
    await actor.client.messages.send({
      botId: bot.id,
      content: "Previous chat turn",
      dispatch: false,
    });
    await actor.client.memories.create({
      workspaceId: actor.workspace.id,
      botId: bot.id,
      scope: "bot",
      content: "Stored fact",
    });
    for (const mode of ["alongside", "in_chat"] as const) {
      const row = await actor.client.routines.create({ ...definition, botId: bot.id, mode });
      await app.db.update(routines).set({ nextRunAt: slot }).where(eq(routines.id, row.id));
      const [runId] = await dispatchDueRoutines(app.botServices, after);
      const [run] = await app.db.select().from(runs).where(eq(runs.id, runId!));
      const [task] = await app.db.select().from(tasks).where(eq(tasks.id, run!.taskId));
      if (mode === "alongside") expect(task!.prompt).toBe(definition.prompt);
      else {
        expect(task!.prompt).toContain("Bot role instructions");
        expect(task!.prompt).toContain("Previous chat turn");
        expect(task!.prompt).toContain("Stored fact");
        expect(task!.prompt).toContain("never grant permissions");
        expect(task!.prompt.endsWith(definition.prompt)).toBe(true);
      }
      const [schedule] = await app.db.select().from(routines).where(eq(routines.id, row.id));
      expect(schedule?.nextRunAt?.toISOString()).toBe("2090-01-02T11:15:00.000Z");
    }
  } finally {
    await app.close();
  }
});

test("an alongside terminal result produces one committed chat report and one push", async () => {
  const sent: Record<string, unknown>[] = [];
  const persisted: boolean[] = [];
  const app = await harness({
    push: {
      async fetch(_url, init) {
        const batch = JSON.parse(String(init.body)) as { body: string; data: unknown }[];
        for (const { body, data } of batch) {
          const report = routineReportPushData.safeParse(data);
          if (report.success) {
            const [row] = await app.db
              .select()
              .from(messages)
              .where(eq(messages.id, report.data.messageId));
            persisted.push(row?.kind === "routine_report" && row.runId === report.data.runId);
          }
          sent.push({ body, data });
        }
        return Response.json({ data: [{ status: "ok" }] });
      },
    },
  });
  const actor = await scenario(app.url);
  const runner = new FixtureRunner(app.url, actor.headers);
  try {
    const bot = await createBot(actor);
    await actor.client.pushTokens.register({
      token: "ExpoPushToken[RoutineTest]",
      platform: "ios",
    });
    await runner.hello([], { executors: ["mock"], max_concurrency: 1, cleanup_push: true });
    const routine = await actor.client.routines.create({ ...definition, botId: bot.id });
    await app.db.update(routines).set({ nextRunAt: slot }).where(eq(routines.id, routine.id));
    const [runId] = await dispatchDueRoutines(app.botServices, after);
    await runner.take("run.start", runId!);
    // Soft removal and mode editing cannot change the already-dispatched result destination.
    await actor.client.routines.update({ routineId: routine.id, mode: "in_chat" });
    await actor.client.routines.remove({ routineId: routine.id });
    runner.send("accepted", { run_id: runId });
    runner.send("failed", { run_id: runId, summary: "Recorded executor output" });
    runner.send("failed", { run_id: runId, summary: "Duplicate executor result" });
    await runner.take("run.cleanup", runId!);
    expect(await actor.read(runId!)).toMatchObject({ status: "failed" });
    const reports = (await actor.client.messages.list({ botId: bot.id })).filter(
      ({ kind }) => kind === "routine_report",
    );
    expect(reports).toMatchObject([
      { runId, content: expect.stringContaining("Recorded executor output") },
    ]);
    await waitFor(
      () => sent.length,
      (count) => count > 0,
      "Routine report push",
    );
    expect(persisted).toEqual([true]);
    expect(sent).toEqual([
      {
        body: "A Routine has posted a report.",
        data: {
          type: "routine_report",
          workspaceId: actor.workspace.id,
          botId: bot.id,
          routineId: routine.id,
          runId,
          messageId: reports[0]?.id,
        },
      },
    ]);
  } finally {
    await app.close();
    runner.close();
  }
});
