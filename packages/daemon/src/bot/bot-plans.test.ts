import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Bot, BotPlanConfig } from "@kipivo/protocol/domain";
import { SqliteStorage } from "@kipivo/storage";
import { BotPlanService } from "./bot-plans.js";
import { botPlanOccurrence, mayNotify, nextBotPlanAt } from "./bot-schedule.js";

const origin = Date.parse("2026-12-12T00:00:00.000Z");
const stamp = (seconds = 0) => new Date(origin + seconds * 1000).toISOString();
const scope = { workspaceId: "workspace", botId: "bot" };
const config: BotPlanConfig = {
  ...scope,
  name: "Daily",
  projectId: "project",
  threadId: "thread",
  schedule: { kind: "interval", intervalSeconds: 60, timeZone: "UTC" },
  quietHours: null,
  notify: true,
  goalId: null,
};

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-plan-test-"));
  const dbPath = path.join(dir, "core.db");
  let storage = new SqliteStorage({ dbPath });
  t.after(() => {
    storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const dates = { createdAt: stamp(), updatedAt: stamp(), version: 1 };
  for (const suffix of ["", "2"]) {
    const workspaceId = scope.workspaceId + suffix;
    const projectId = config.projectId + suffix;
    storage.workspaces.insert({ id: workspaceId, name: "Demo", ...dates });
    storage.projects.insert({
      id: projectId,
      workspaceId,
      name: "Demo",
      kind: "directory",
      rootPath: dir + suffix,
      ...dates,
    });
    const bot: Bot = {
      id: scope.botId + suffix,
      workspaceId,
      name: "Demo",
      avatar: "",
      environment: "local",
      skills: [],
      folders: [],
      memory: "",
      instructions: "",
      modelProfile: "test",
      createdAt: stamp(),
    };
    storage.bots.insert(bot);
    storage.bots.bind(bot, projectId, "read");
    for (const threadId of ["thread", "other"])
      storage.bots.append({
        workspaceId,
        botId: bot.id,
        id: randomUUID(),
        threadId,
        requestId: randomUUID(),
        question: "Hi",
        answer: "Hello",
        references: [],
        runId: null,
        createdAt: stamp(),
      });
    const taskId = "task" + suffix;
    const runId = "run" + suffix;
    const executionId = "exec" + suffix;
    storage.tasks.insert({ id: taskId, projectId, workspaceId, prompt: "Test", ...dates });
    storage.runs.insert({
      id: runId,
      projectId,
      workspaceId,
      taskId,
      executionId,
      status: "failed",
      executorMode: "api",
      parentRunId: null,
      forkFromCheckpointId: null,
      ...dates,
      lastCheck: { digest: "a".repeat(40), checkId: "check" + suffix, status: "failed" },
    });
    for (const id of ["pending", "timeout"])
      storage.approvals.insert({
        id: id + suffix,
        workspaceId,
        runId,
        executionId,
        summary: "Preview",
        actionKind: "tool",
        digest: "a".repeat(64),
        status: "pending",
        expiresAt: stamp(id === "timeout" ? 500 : 3600),
        createdAt: stamp(),
        version: 1,
      });
  }
  let now = origin,
    busy = false;
  const service = () => new BotPlanService({ storage, nowMs: () => now, isBusy: () => busy });
  let api = service();
  return {
    get api() {
      return api;
    },
    get storage() {
      return storage;
    },
    restart() {
      storage.close();
      storage = new SqliteStorage({ dbPath });
      api = service();
    },
    tick(seconds: number) {
      now = origin + seconds * 1000;
      api.tick(now);
    },
    busy(value: boolean) {
      busy = value;
    },
    login() {
      api.session("desktop", stamp(7200));
    },
  };
}

test("daily checks skip DST gaps and use the first occurrence of a repeated wall time", () => {
  const daily = { kind: "daily" as const, timeZone: "America/New_York", time: "02:30" };
  assert.equal(nextBotPlanAt(daily, Date.parse("2026-03-07T07:30Z")), "2026-03-09T06:30:00.000Z");
  const schedule = { ...daily, time: "01:30" };
  const nextAt = nextBotPlanAt(schedule, Date.parse("2026-11-01T02:00Z"));
  assert.equal(nextAt, "2026-11-01T05:30:00.000Z");
  assert.deepEqual(botPlanOccurrence({ schedule, nextAt }, Date.parse("2026-11-01T06:32Z")), {
    scheduledFor: nextAt,
    nextAt: "2026-11-02T06:30:00.000Z",
  });
  assert.equal(
    nextBotPlanAt({ ...daily, time: "09:00", timeZone: "Asia/Shanghai" }, origin),
    stamp(3600),
  );
  assert.equal(
    nextBotPlanAt(
      { ...daily, time: "09:00", timeZone: "Asia/Shanghai", weekdaysOnly: true },
      origin,
    ),
    stamp(2 * 86400 + 3600),
  );
  const settings = { ...config, quietHours: { start: "22:00", end: "06:00" } };
  assert.equal(mayNotify(settings, origin), false);
  assert.equal(mayNotify(settings, origin + 6 * 3600_000), true);
});

test("offline catch-up, overlap, restart before and after delivery, scope and read receipts", (t) => {
  const f = fixture(t);
  const plan = f.api.create(config);
  f.tick(223);
  assert.deepEqual(f.api.history(plan), []);
  f.login();
  f.busy(true);
  f.tick(223);
  f.tick(223);
  assert.equal(f.api.list(scope)[0]?.nextAt, stamp(240));
  const pending = f.api.history(plan);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.scheduledFor, stamp(180));
  assert.equal(pending[0]?.status, "pending");
  f.restart();
  f.login();
  f.tick(241);
  assert.equal(f.api.history(plan)[0]?.reason, "overlap");
  f.busy(false);
  f.tick(242);
  const report = f.api.reports(scope)[0]!;
  assert.equal(report.id, pending[0]?.id);
  assert.equal(report.completedAt, stamp(242));
  assert.deepEqual(
    report.findings.map((v) => v.runId),
    ["run", "run", "run", "run"],
  );
  assert.deepEqual(f.api.reports({ ...scope, threadId: "other" }), []);
  assert.equal(f.api.notifications(scope).length, 1);
  f.restart();
  f.login();
  f.tick(242);
  assert.equal(f.api.notifications(scope).length, 0);
  assert.equal(f.api.reports(scope).length, 1);
  assert.throws(() =>
    f.api.read({ workspaceId: "workspace2", botId: "bot2", receiptId: report.id }),
  );
  f.storage.approvals.resolve({
    id: "pending",
    expectedVersion: 1,
    status: "denied",
    resolvedAt: stamp(250),
  });
  f.tick(501);
  assert.equal(f.api.history(plan)[0]?.reason, "no_change");
  assert.deepEqual(
    f.api.reports(scope)[0]?.findings.map((x) => x.resolved),
    [false, false, true, true],
  );
  f.api.read({ ...scope, receiptId: report.id });
  assert.equal(f.api.reports({ ...scope, unreadOnly: true }).length, 0);
  assert.equal(f.storage.runs.list(scope.workspaceId).length, 1);
});

test("manual idempotency, quiet hours, target confirmation, optimistic edits, pause and removal", (t) => {
  const f = fixture(t);
  f.login();
  const p = f.api.create({ ...config, quietHours: { start: "23:30", end: "08:00" } });
  const manual = { ...p, requestId: randomUUID() };
  const report = f.api.run(manual);
  assert.equal(report.status, "reported");
  assert.equal(report.notify, false);
  assert.deepEqual(f.api.notifications(scope), []);
  assert.equal(f.api.run(manual).id, report.id);
  assert.equal(f.api.run({ ...p, requestId: randomUUID() }).reason, "no_change");
  assert.throws(() => f.api.update({ ...p, threadId: "other" }));
  const changed = f.api.update({ ...p, threadId: "other", confirmTarget: true });
  assert.equal(changed.threadId, "other");
  assert.throws(() => f.api.pause(p));
  const paused = f.api.pause(changed);
  f.tick(233);
  assert.equal(f.api.history(p).length, 2);
  const resumed = f.api.resume(paused);
  assert.equal(resumed.nextAt, stamp(293));
  f.storage.botPlans.pauseFolder(p.workspaceId, p.botId, p.projectId);
  const detached = f.api.list(scope)[0]!;
  assert.equal(detached.paused, "folder_missing");
  assert.equal(f.api.remove(detached), true);
  assert.deepEqual(f.api.reports(scope), []);
});

test("reject foreign targets, suspend inactive goals and stop on session expiry", (t) => {
  const f = fixture(t);
  assert.throws(() => f.api.create({ ...config, threadId: "missing" }));
  assert.throws(() => f.api.create({ ...config, projectId: "project2" }));
  const goal = {
    goalId: "goal",
    workspaceId: scope.workspaceId,
    title: "Demo",
    kind: "ongoing" as const,
    state: "active" as const,
    domain: null,
    description: null,
    rules: [],
    doneWhen: [],
    createdAt: stamp(),
    updatedAt: stamp(),
    revision: 1,
  };
  f.storage.goals.insert(goal);
  const plan = f.api.create({ ...config, goalId: goal.goalId });
  f.api.session("desktop", stamp(59));
  f.tick(60);
  assert.equal(f.api.history(plan).length, 0);
  assert.throws(() => f.api.run({ ...plan, requestId: randomUUID() }));
  f.login();
  f.storage.goals.update({ ...goal, state: "completed", revision: 2 });
  f.tick(61);
  assert.equal(f.api.history(plan)[0]?.reason, "goal_inactive");
  assert.equal(f.api.list(scope)[0]?.paused, "goal_inactive");
  assert.deepEqual(f.api.reports(scope), []);
});

test("desktop inbox spans private workspaces, claims once and respects quiet and auth", (t) => {
  const f = fixture(t);
  f.login();
  const p = f.api.create(config);
  const q = f.api.create({
    ...config,
    botId: "bot2",
    workspaceId: "workspace2",
    projectId: "project2",
    threadId: "other",
    quietHours: { start: "22:00", end: "07:00" },
  });
  f.tick(60);
  assert.equal(f.api.inbox(false).length, 2);
  const entries = f.api.inbox(true);
  assert.equal(entries.find((e) => e.botId === p.botId)?.claimed, true);
  const quiet = entries.find((e) => e.botId === q.botId)!;
  assert.equal(quiet.threadId, "other");
  assert.equal(quiet.claimed, false);
  assert.ok(f.api.inbox(true).every((e) => !e.claimed));
  assert.equal(f.api.notifications(scope).length, 0);
  f.api.session("desktop", null);
  f.api.session("cli", stamp(500));
  assert.deepEqual(f.api.inbox(true), []);
  f.login();
  f.api.read({ ...q, receiptId: quiet.id });
  assert.equal(f.api.inbox(false).length, 1);
});
