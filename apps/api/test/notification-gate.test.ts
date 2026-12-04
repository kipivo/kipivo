import { expect, test } from "bun:test";
import { notifications, routines, workspaces } from "@kipivo/db/schema";
import { eq } from "drizzle-orm";
import { evaluateNotificationGate, normalizeDigest } from "../src/productivity/notification-gate";
import {
  createApprovalPush,
  createBudgetPush,
  createRoutineReportPush,
  createRunPush,
  createTakeoverPush,
} from "../src/push";
import { observeRequest, type LogRecord } from "../src/observability";
import { dispatchDueRoutines } from "../src/routines/routine-scheduler";
import { harness, scenario, waitFor } from "./harness";

const now = new Date("2030-03-01T23:15:00Z");
const hours = { start: "23:00", end: "06:00", timezone: "UTC" };
const brokenRedis = {
  async send() {
    throw new Error("private Redis diagnostic");
  },
};

test("silent, urgent and quiet dispositions short-circuit without touching Redis", async () => {
  const base = { workspaceId: "fixture", userId: "owner", redis: brokenRedis, now };
  expect(
    await evaluateNotificationGate({ ...base, kind: "routine_report", quiet: true, silent: true }),
  ).toEqual({ disposition: "silent", reason: "no_change" });
  for (const kind of ["approval_pending", "run_failed", "human_takeover"]) {
    expect(await evaluateNotificationGate({ ...base, kind, urgent: true, quiet: true })).toEqual({
      disposition: "deliver_now",
      reason: "urgent",
    });
  }
  expect(await evaluateNotificationGate({ ...base, kind: "routine_report", quiet: true })).toEqual({
    disposition: "deferred",
    reason: "quiet_hours",
  });
  expect(await evaluateNotificationGate({ ...base, kind: "routine_report" })).toEqual({
    disposition: "deliver_now",
    reason: "gate_fallback",
  });
  expect(normalizeDigest(" [KIPIVO_NO_CHANGE]\n Cafe\u0301\t checks ")).toBe(
    normalizeDigest("Café checks"),
  );
  expect(normalizeDigest("Café checks")).toMatch(/^[0-9a-f]{64}$/);
});

test("Redis atomically deduplicates reports and shares an expiring push cap across workspaces", async () => {
  const app = await harness();
  const { redis } = app.botServices.realtime;
  const database = app.databaseName;
  const report = {
    kind: "routine_report",
    userId: "fixture",
    workspaceId: "first",
    database,
    redis,
    now,
    hourlyPushCap: 2,
  };
  const dedupeKey = `kipivo:notify:dedupe:${database}:fixture:first:routine:${normalizeDigest("Café checks")}`;
  const capKey = `kipivo:notify:cap:${database}:fixture:2030-03-01T23`;
  const nextKey = `kipivo:notify:cap:${database}:fixture:2030-03-02T00`;
  const otherUserKey = `kipivo:notify:cap:${database}:other:2030-03-01T23`;
  try {
    const repeats = await Promise.all(
      ["Café checks", " Cafe\u0301  checks\n", "[KIPIVO_NO_CHANGE]\nCafé checks"].map((content) =>
        evaluateNotificationGate({ ...report, dedupeScope: "first:routine", content }),
      ),
    );
    expect(repeats.filter(({ disposition }) => disposition === "deliver_now")).toHaveLength(1);
    expect(repeats.filter(({ reason }) => reason === "duplicate_cooldown")).toHaveLength(2);
    expect(await redis.get(capKey)).toBe("1");
    expect(Number(await redis.send("TTL", [dedupeKey]))).toBeGreaterThan(21_590);
    expect(Number(await redis.send("TTL", [capKey]))).toBeGreaterThan(7_190);

    const competing = await Promise.all(
      Array.from({ length: 5 }, () =>
        evaluateNotificationGate({ ...report, kind: "run_completed", workspaceId: "second" }),
      ),
    );
    expect(competing.filter(({ disposition }) => disposition === "deliver_now")).toHaveLength(1);
    expect(competing.filter(({ reason }) => reason === "hourly_budget_exceeded")).toHaveLength(4);
    expect(
      (await evaluateNotificationGate({ ...report, now: new Date("2030-03-02T00:00:00Z") }))
        .disposition,
    ).toBe("deliver_now");
    expect((await evaluateNotificationGate({ ...report, userId: "other" })).disposition).toBe(
      "deliver_now",
    );
  } finally {
    await redis.send("DEL", [dedupeKey, capKey, nextKey, otherUserKey]);
    await app.close();
  }
});

test("bootstrapped cloud routine pushes preserve normalized duplicate reports in chat and inbox", async () => {
  const delivered: Record<string, unknown>[] = [];
  const summaries = [
    "Café checks passed.",
    "Cafe\u0301   checks passed.",
    "[KIPIVO_NO_CHANGE]\nNo change.",
    "New result.",
  ];
  let modelCalls = 0;
  const app = await harness({
    botRuntime: {
      start: () => ({
        steer: () => false,
        result: Promise.resolve({ text: summaries[modelCalls++]! }),
      }),
    },
    push: {
      now: () => now,
      async fetch(_url, init) {
        delivered.push(
          ...JSON.parse(String(init.body)).map((item: { data: unknown }) => item.data),
        );
        return Response.json({ data: [{ status: "ok" }] });
      },
    },
  });
  try {
    const actor = await scenario(app.url);
    const workspaceId = actor.workspace.id;
    const bot = await actor.client.bots.create({
      workspaceId,
      name: "Report Bot",
      rolePrompt: "Report checks.",
      runtimeMode: "cloud_pi",
      defaultProjectId: actor.project.id,
      defaultExecutor: "mock",
    });
    await actor.client.pushTokens.register({
      token: "ExpoPushToken[cloud-routine-gate]",
      platform: "ios",
    });
    const routine = await actor.client.routines.create({
      botId: bot.id,
      name: "Check report",
      prompt: "Summarize checks",
      cron: "0 * * * *",
      timezone: "UTC",
      mode: "alongside",
      onlyNotifyOnChange: true,
    });
    const reportIds: string[] = [];
    for (let index = 0; index < summaries.length; index++) {
      const due = new Date(Date.UTC(2091, 0, 1, index));
      await app.db.update(routines).set({ nextRunAt: due }).where(eq(routines.id, routine.id));
      await dispatchDueRoutines(app.botServices, due);
      const content = index === 2 ? "No change." : summaries[index];
      const report = await waitFor(
        async () =>
          (await actor.client.messages.list({ botId: bot.id })).find(
            (item) => item.kind === "routine_report" && item.content === content,
          ),
        Boolean,
        `routine report ${index}`,
      );
      reportIds.push(report!.id);
      if (index !== 2) {
        await waitFor(
          () =>
            app.db
              .select()
              .from(notifications)
              .where(eq(notifications.eventKey, `routine:${report!.id}`)),
          (rows) => rows.length === 1,
          `routine Inbox entry ${index}`,
        );
      }
    }
    await waitFor(
      () => delivered.length,
      (count) => count >= 2,
      "first and changed routine pushes",
    );
    expect(delivered).toEqual(
      [0, 3].map((index) => ({
        type: "routine_report",
        workspaceId,
        botId: bot.id,
        routineId: routine.id,
        messageId: reportIds[index],
      })),
    );
    expect(
      await app.db
        .select()
        .from(notifications)
        .where(eq(notifications.eventKey, `routine:${reportIds[2]}`)),
    ).toEqual([]);
    expect(modelCalls).toBe(4);
  } finally {
    await app.close();
  }
});

test("pushes keep quiet and capped notices in the inbox, bypass limits when urgent, and fail open safely", async () => {
  const app = await harness();
  try {
    const actor = await scenario(app.url);
    const workspaceId = actor.workspace.id;
    const [owner] = await app.db
      .select({ userId: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const { redis } = app.botServices.realtime;
    const capKey = `kipivo:notify:cap:${app.databaseName}:${owner!.userId}:2030-03-01T23`;
    const delivered: unknown[] = [];
    const logs: LogRecord[] = [];
    const options = {
      redis,
      database: app.databaseName,
      now: () => now,
      async fetch(_url: string, init: RequestInit) {
        delivered.push(
          ...JSON.parse(String(init.body)).map((item: { data: unknown }) => item.data),
        );
        return Response.json({ data: [{ status: "ok" }] });
      },
    };
    await actor.client.pushTokens.register({
      token: "ExpoPushToken[gate-urgent-test]",
      platform: "ios",
    });
    const botId = Bun.randomUUIDv7();
    const report = {
      botId,
      workspaceId,
      routineId: Bun.randomUUIDv7(),
      messageId: Bun.randomUUIDv7(),
      summaryDigestSource: "private routine summary",
    };
    const run = { id: Bun.randomUUIDv7(), taskId: actor.task.id };
    const approval = { approvalId: Bun.randomUUIDv7(), workspaceId, botId };
    const takeover = { ...approval, approvalId: Bun.randomUUIDv7() };
    await redis.send("SET", [capKey, "10", "EX", "60"]);
    try {
      await observeRequest(
        (record) => logs.push(record),
        async () => {
          const pushRun = createRunPush(app.db, options);
          await actor.client.notifications.saveQuietHours({ hours });
          await createRoutineReportPush(app.db, options)(report);
          expect(await redis.get(capKey)).toBe("10");
          expect(delivered).toEqual([]);

          await pushRun({ ...run, status: "awaiting_review" });
          await pushRun({ ...run, status: "failed" });
          await createApprovalPush(app.db, options)(approval);
          await createTakeoverPush(app.db, options)(takeover);
          expect(await redis.get(capKey)).toBe("10");

          await actor.client.notifications.saveQuietHours({ hours: null });
          await pushRun({ ...run, status: "completed" });
          await createBudgetPush(app.db, options)({ workspaceId, botId });
          const later = { ...report, messageId: Bun.randomUUIDv7() };
          await createRoutineReportPush(app.db, { ...options, redis: brokenRedis })(later);
          expect(delivered).toEqual([
            { task_id: run.taskId, run_id: run.id },
            { task_id: run.taskId, run_id: run.id },
            { type: "approval.requested", ...approval },
            { type: "approval.requested", ...takeover },
            {
              type: "routine_report",
              workspaceId,
              botId,
              routineId: later.routineId,
              messageId: later.messageId,
            },
          ]);
          return undefined;
        },
      );
      expect(
        logs
          .filter(({ event }) => event === "notification_gated")
          .map(({ kind, disposition, reason }) => [kind, disposition, reason]),
      ).toEqual([
        ["routine_report", "deferred", "quiet_hours"],
        ["approval_pending", "deliver_now", "urgent"],
        ["run_failed", "deliver_now", "urgent"],
        ["approval_pending", "deliver_now", "urgent"],
        ["human_takeover", "deliver_now", "urgent"],
        ["run_completed", "in_app_only", "hourly_budget_exceeded"],
        ["budget_alert", "in_app_only", "hourly_budget_exceeded"],
        ["routine_report", "deliver_now", "gate_fallback"],
      ]);
      expect(logs.some(({ event }) => event === "notification_gate_redis_failed")).toBe(true);
      expect(JSON.stringify(logs)).not.toContain("private");
      expect(JSON.stringify(logs)).not.toContain(owner!.userId);
      const inbox = await actor.client.notifications.list({ workspaceId });
      expect(inbox.items).toHaveLength(8);
      expect(inbox.items.every(({ body }) => body === "")).toBe(true);
    } finally {
      await redis.del(capKey);
    }
  } finally {
    await app.close();
  }
});
