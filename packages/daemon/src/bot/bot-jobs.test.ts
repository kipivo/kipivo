import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type {
  Bot,
  BotJob,
  BotJobAction,
  BotJobInput,
  BotJobStepInput,
  Run,
} from "@kipivo/protocol/domain";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import { SqliteStorage } from "@kipivo/storage";
import { BotJobService, validateBotJobGraph, parseJobSuggestion } from "./bot-jobs.js";

const scope = { botId: "a", workspaceId: "ws-a" };
function step(id: string, botId: string, dependsOn: string[] = []): BotJobStepInput {
  return { id, botId, kind: "run", projectId: "p-" + botId, prompt: "task " + id, dependsOn };
}
const config: BotJobInput = {
  ...scope,
  title: "Release",
  doneWhen: "All verified",
  reviewAt: null,
  parallelism: 2,
  steps: [step("one", "a"), step("two", "b"), step("three", "c", ["one", "two"])],
};
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "job-"));
  const dbPath = path.join(dir, "core.db");
  const now = Date.now();
  const dates = {
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    version: 1,
  };
  const storage = new SqliteStorage({ dbPath });
  for (const id of ["a", "b", "c"]) {
    const workspaceId = "ws-" + id;
    const bot: Bot = {
      id,
      workspaceId,
      avatar: "",
      instructions: "",
      modelProfile: "demo",
      skills: [],
      folders: [],
      memory: "",
      name: id,
      environment: "local",
      createdAt: dates.createdAt,
    };
    storage.workspaces.insert({ id: workspaceId, name: id, ...dates });
    storage.bots.insert(bot);
    fs.mkdirSync(path.join(dir, id));
    storage.projects.insert({
      id: "p-" + id,
      workspaceId,
      kind: "directory",
      rootPath: path.join(dir, id),
      name: id,
      ...dates,
    });
    storage.bots.bind(bot, "p-" + id, "write");
  }
  const launched: string[] = [];
  const cancelled: string[] = [];
  let signed = true;
  let listener: ((ev: WorkspaceEvent) => void) | undefined;
  let abandon = false;
  function makeService() {
    return new BotJobService({
      storage,
      active: () => signed,
      nowMs: () => now,
      provider: () => ({ name: "demo", provider: "openai", modelId: "test", hasApiKey: true }),
      engine: {
        onWorkspaceEvent(fn) {
          listener = fn;
          return () => {
            listener = undefined;
          };
        },
        executeCommand({ body, commandId }) {
          assert.equal(body.type, "run.cancel");
          cancelled.push(body.runId);
          return { ok: true, commandId, workspaceSeq: 1, replayed: false, data: {} };
        },
        async flushOutbox() {
          return 0;
        },
      },
      botService: {
        async ask() {
          throw new Error("Unexpected review");
        },
        async execute(input) {
          const { botId, workspaceId, projectId, prompt, turnId } = input;
          assert.equal(input.confirm, true);
          assert.equal(input.modelProfile, "demo");
          assert.equal(input.environment, "local");
          launched.push(prompt);
          if (abandon) return new Promise<never>(() => {});
          const taskId = randomUUID(),
            runId = randomUUID();
          storage.tasks.insert({ id: taskId, workspaceId, projectId, prompt, ...dates });
          storage.runs.insert({
            id: runId,
            workspaceId,
            projectId,
            taskId,
            executionId: randomUUID(),
            status: "running",
            executorMode: "api",
            parentRunId: null,
            forkFromCheckpointId: null,
            ...dates,
          });
          const bot = storage.bots.get(workspaceId, botId)!;
          storage.bots.attachRun(storage.bots.find(bot, "id", turnId)!, runId);
          return { runId };
        },
      },
    });
  }
  let api = makeService();
  t.after(() => {
    api.close();
    storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function act(job: BotJob, action: BotJobAction["action"], stepId?: string) {
    return api.act({
      ...scope,
      id: job.id,
      action,
      version: job.version,
      confirmDigest: job.digest,
      stepId,
      note: "Verified",
    });
  }
  async function finish(job: BotJob, index: number, status: Run["status"], retryBlocked = false) {
    const runId = api.get(job).steps[index]!.runId!;
    const run = storage.runs.get(runId)!;
    storage.runs.updateState({
      id: runId,
      expectedVersion: run.version,
      patch: {
        updatedAt: dates.updatedAt,
        status,
        retryBlocked,
      },
    });
    listener?.({
      entityType: "run",
      entityId: runId,
      workspaceId: run.workspaceId,
      workspaceSeq: 1,
      kind: "run." + status,
      eventId: randomUUID(),
      at: dates.updatedAt,
      version: 2,
      payload: {},
    });
    await setImmediate();
  }
  return {
    get api() {
      return api;
    },
    storage,
    launched,
    cancelled,
    act,
    finish,
    restart() {
      api.close();
      api = makeService();
      api.tick(now);
    },
    signed(value: boolean) {
      signed = value;
    },
    abandon() {
      abandon = true;
    },
    tick() {
      api.tick(now);
    },
  };
}

test("reject invalid graphs and changed target authorizations without dispatch", (t) => {
  const f = fixture(t);
  assert.throws(() => validateBotJobGraph([step("one", "a", ["unknown"])]));
  assert.throws(() => validateBotJobGraph([step("one", "a", ["two"]), step("two", "b", ["one"])]));
  assert.throws(() => validateBotJobGraph([step("one", "a"), step("one", "b")]));
  const draft = f.api.create(config);
  assert.throws(() => f.act({ ...draft, digest: "wrong" }, "start"));
  assert.throws(() => f.api.get({ ...draft, botId: "b" }));
  const b = f.storage.bots.get("ws-b", "b")!;
  f.storage.bots.access(b, "p-b", "read");
  assert.throws(() => f.act(draft, "start"));
  f.storage.bots.access(b, "p-b", "write");
  f.storage.bots.update({ ...b, memory: "different" });
  assert.throws(() => f.act(draft, "start"));
  f.storage.bots.update({ ...b, environment: "remote" });
  assert.throws(() => f.api.create(config));
  assert.equal(f.launched.length, 0);
});
test("independent Bots run concurrently and dependencies wake from committed events", async (t) => {
  const f = fixture(t);
  const job = f.api.create({ ...config, reviewAt: new Date(0).toISOString() });
  f.act(job, "start");
  await setImmediate();
  assert.deepEqual(f.launched, ["task one", "task two"]);
  f.restart();
  assert.equal(f.launched.length, 2);
  await f.finish(job, 0, "succeeded");
  assert.equal(f.launched.length, 2);
  await f.finish(job, 1, "succeeded");
  assert.deepEqual(f.launched, ["task one", "task two", "task three"]);
  await f.finish(job, 2, "succeeded");
  assert.equal(f.api.get(job).status, "verifying");
  assert.equal(f.storage.goals.get(job.id)?.state, "active");
  assert.equal(f.api.get(job).events.filter((e) => e.state === "review_due").length, 1);
  f.act(f.api.get(job), "complete");
  assert.equal(f.storage.goals.get(job.id)?.state, "completed");
  assert.ok(f.storage.goals.listProgress(job.id).length >= 4);
});
test("expired login and pause prevent new dispatch, cancellation uses Core", async (t) => {
  const f = fixture(t);
  const job = f.api.create({ ...config, parallelism: 1 });
  f.act(job, "start");
  await setImmediate();
  f.act(f.api.get(job), "pause");
  await f.finish(job, 0, "succeeded");
  assert.equal(f.launched.length, 1);
  f.signed(false);
  assert.throws(() => f.api.get(job));
  f.tick();
  assert.equal(f.launched.length, 1);
  f.signed(true);
  f.act(f.api.get(job), "resume");
  await setImmediate();
  assert.equal(f.launched.length, 2);
  const running = f.api.get(job);
  f.act(running, "cancel");
  assert.deepEqual(f.cancelled, [running.steps[1]!.runId]);
  assert.equal(f.api.get(job).status, "cancelled");
});
test("ambiguous dispatch after restart is held for inspection and never replayed", (t) => {
  const f = fixture(t);
  f.abandon();
  const job = f.api.create({ ...config, parallelism: 1 });
  f.act(job, "start");
  f.restart();
  f.tick();
  const blocked = f.api.get(job);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.steps[0]?.status, "uncertain");
  assert.throws(() => f.act(blocked, "retry", "one"));
  assert.equal(f.launched.length, 1);
});
test("fresh confirmation can retry safe failures only, interrupted or side-effectful runs cannot replay", async (t) => {
  const f = fixture(t);
  const job = f.api.create({ ...config, steps: [step("one", "a")] });
  f.act(job, "start");
  await setImmediate();
  await f.finish(job, 0, "failed");
  f.tick();
  f.restart();
  const first = f.api.get(job);
  assert.equal(f.launched.length, 1);
  f.act(first, "retry", "one");
  await setImmediate();
  assert.equal(f.launched.length, 2);
  assert.equal(f.api.get(job).steps[0]!.attempts.length, 1);
  await f.finish(job, 0, "failed", true);
  assert.throws(() => f.act(f.api.get(job), "retry", "one"));
  assert.equal(f.launched.length, 2);
});
test("archiving a participant pauses all related goals and never auto-resumes", async (t) => {
  const f = fixture(t);
  const job = f.api.create({ ...config, parallelism: 1 });
  f.act(job, "start");
  await setImmediate();
  f.storage.botJobs.pauseScope({ workspaceId: "ws-b", id: "b" });
  await f.finish(job, 0, "succeeded");
  f.restart();
  assert.equal(f.api.get(job).status, "paused");
  assert.equal(f.storage.goals.get(job.id)?.state, "paused");
  assert.equal(f.launched.length, 1);
});

test("suggestions remain local review drafts and cannot select assignees or bypass confirmation", () => {
  const proposal = parseJobSuggestion(
    '[{"prompt":"Check","after":[]},{"prompt":"Assess","after":[1]}]',
    "owner",
  );
  assert.deepEqual(proposal[1]?.dependsOn, ["s1"]);
  assert.ok(proposal.every((s) => s.kind === "review" && s.botId === "owner" && !s.projectId));
  assert.throws(() =>
    parseJobSuggestion('[{"prompt":"Check","after":[],"botId":"other","kind":"run"}]', "owner"),
  );
  assert.throws(() => parseJobSuggestion('[{"prompt":"Cycle","after":[1]}]', "owner"));
});

test("replanning a paused goal preserves attempted work, invalidates stale approvals and never auto-resumes", async (t) => {
  const f = fixture(t);
  const draft = f.api.create({ ...config, parallelism: 1 });
  const revise = (job: BotJob, steps: BotJobStepInput[]) =>
    f.api.revise({
      ...scope,
      id: job.id,
      version: job.version,
      confirmDigest: job.digest,
      steps,
      parallelism: 1,
      reviewAt: null,
    });
  const next = [step("follow-up", "b", ["one"])];
  assert.throws(() => revise(draft, next));
  assert.throws(() => revise(draft, [step("loop", "b", ["loop"])]));
  f.act(draft, "start");
  await setImmediate();
  assert.throws(() => revise(f.api.get(draft), next));
  const pausing = f.act(f.api.get(draft), "pause");
  assert.throws(() => revise(pausing, next));
  await f.finish(draft, 0, "succeeded");
  const paused = f.api.get(draft);
  assert.equal(paused.status, "paused");
  assert.throws(() => revise(paused, [step("one", "c")]));
  const revised = revise(paused, next);
  assert.equal(revised.status, "paused");
  assert.deepEqual(revised.steps[0], paused.steps[0]);
  assert.equal(revised.steps[1]!.id, "follow-up");
  assert.equal(revised.events.at(-1)?.state, "replanned");
  assert.notEqual(revised.digest, paused.digest);
  assert.throws(() => f.act(paused, "resume"));
  assert.throws(() => revise(paused, next));
  f.restart();
  assert.deepEqual(f.launched, ["task one"]);
  f.act(revised, "resume");
  await setImmediate();
  assert.deepEqual(f.launched, ["task one", "task follow-up"]);
});

test("a draft cannot start after the approved folder is replaced or project memory changes", (t) => {
  const f = fixture(t);
  const goal = f.api.create({ ...config, steps: [step("inspect", "a")] });
  const path = goal.steps[0]!.folder!;
  fs.renameSync(path, path + "-old");
  fs.mkdirSync(path);
  assert.throws(() => f.act(goal, "start"));
  const refreshed = f.act(goal, "refresh");
  f.storage.botLibrary.save(
    {
      ...scope,
      id: "m",
      text: "Run local checks",
      projectId: "p-a",
      key: "checks",
      version: 1,
      sourceTurnId: null,
      sourceRunId: null,
      createdAt: goal.createdAt,
      updatedAt: goal.createdAt,
    },
    false,
  );
  assert.throws(() => f.act(refreshed, "start"));
  assert.equal(f.launched.length, 0);
});
