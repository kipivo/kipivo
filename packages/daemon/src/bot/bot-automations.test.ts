import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { SkillRegistry } from "@kipivo/core";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import {
  BotAutomationInputSchema,
  BotAutomationSchema,
  type Bot,
  type BotAutomation,
  type BotAutomationAction,
  type BotAutomationInput,
  type Run,
} from "@kipivo/protocol/domain";
import { SqliteStorage } from "@kipivo/storage";
import { testTools } from "./chat-tools/test-helpers.js";
import { BotAutomationService } from "./bot-automations.js";
import type { ProviderProfileStatus } from "../adapters/provider-config.js";

const epoch = Date.parse("2026-12-12T00:00:00Z");
const stamp = (seconds: number) => new Date(epoch + seconds * 1000).toISOString();
const scope = { workspaceId: "workspace", botId: "bot" };
const projectId = "project";
const input: BotAutomationInput & { projectId: string } = {
  ...scope,
  threadId: "thread",
  projectId,
  name: "Monitor",
  prompt: "Check the build",
  schedule: { kind: "interval", intervalSeconds: 60, timeZone: "UTC" },
  maxRuns: 5,
  failureLimit: 2,
};
const action = (a: BotAutomation, kind: BotAutomationAction["action"]): BotAutomationAction => ({
  ...scope,
  id: a.id,
  version: a.version,
  confirmDigest: a.digest,
  action: kind,
});

function fixture(
  t: TestContext,
  kind: "directory" | "git" = "directory",
  githubFetch?: typeof fetch,
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "auto-")));
  const folder = path.join(root, "repo");
  fs.mkdirSync(folder);
  const dbPath = path.join(root, "core.db");
  let db = new SqliteStorage({ dbPath });
  const dates = { createdAt: stamp(0), updatedAt: stamp(0), version: 1 };
  db.workspaces.insert({ id: scope.workspaceId, name: "Demo", ...dates });
  const bot: Bot = {
    id: scope.botId,
    workspaceId: scope.workspaceId,
    name: "test",
    modelProfile: "profile",
    instructions: "",
    environment: "local",
    skills: [],
    avatar: "",
    memory: "",
    createdAt: stamp(0),
    folders: [],
  };
  db.bots.insert(bot);
  db.projects.insert({
    workspaceId: bot.workspaceId,
    id: projectId,
    kind,
    rootPath: folder,
    name: "repo",
    ...dates,
  });
  db.bots.bind(bot, projectId, "write");
  db.bots.append({
    ...scope,
    threadId: input.threadId,
    requestId: randomUUID(),
    id: "start",
    createdAt: stamp(0),
    question: "Hi",
    answer: "Hello",
    references: [],
    runId: null,
  });
  let now = epoch,
    active = true,
    busy = false;
  let outcome: "run" | "reject" | "abandon" | "partiallyAttached" = "run";
  let listener: ((event: WorkspaceEvent) => void) | undefined;
  const calls: string[] = [];
  const profile: ProviderProfileStatus = {
    name: "profile",
    provider: "openai",
    modelId: "demo",
    baseUrl: "https://example.org/v1",
    hasApiKey: true,
  };
  function start() {
    return new BotAutomationService({
      ...(githubFetch ? { githubFetch } : {}),
      storage: db,
      active: () => active,
      nowMs: () => now,
      provider: () => profile,
      validFolder: (f) => f.rootPath === folder,
      engine: {
        skills: new SkillRegistry(),
        onWorkspaceEvent(fn) {
          listener = fn;
          return () => {
            listener = undefined;
          };
        },
      },
      botService: {
        isBusy: () => busy,
        async ask(args) {
          calls.push(args.requestId);
          if (outcome === "reject") throw new Error("MODEL_OFFLINE");
          const turn = {
            id: randomUUID(),
            workspaceId: args.workspaceId,
            botId: args.botId,
            threadId: args.threadId ?? input.threadId,
            requestId: args.requestId,
            question: args.question,
            answer: "Beijing is sunny, 2°C.",
            projectIds: [],
            references: [],
            createdAt: stamp(0),
            runId: null,
            initiatedBy: args.initiatedBy,
          };
          db.bots.append(turn);
          return turn;
        },
        async execute(args) {
          assert.equal(args.confirm, true);
          assert.equal(args.prompt, input.prompt);
          assert.equal(args.botId, bot.id);
          assert.equal(args.workspaceId, bot.workspaceId);
          assert.equal(args.projectId, projectId);
          assert.equal(args.environment, bot.environment);
          assert.equal(args.modelProfile, bot.modelProfile);
          calls.push(args.turnId);
          if (outcome === "reject") throw new Error("HOST_OFFLINE");
          if (outcome === "abandon") return new Promise<never>(() => {});
          const runId = randomUUID(),
            taskId = randomUUID(),
            executionId = randomUUID();
          db.tasks.insert({
            id: taskId,
            workspaceId: bot.workspaceId,
            projectId,
            prompt: args.prompt,
            ...dates,
          });
          db.runs.insert({
            id: runId,
            workspaceId: bot.workspaceId,
            projectId,
            taskId,
            executionId,
            parentRunId: null,
            forkFromCheckpointId: null,
            executorMode: "api",
            status: "running",
            ...dates,
          });
          if (outcome === "partiallyAttached") {
            db.receipts.insert({
              workspaceId: bot.workspaceId,
              deviceId: bot.id,
              nonce: randomUUID(),
              commandId: "bot_" + args.turnId + "_run.start",
              commandType: "run.start",
              createdAt: stamp(0),
              resultJson: JSON.stringify({ ok: true, data: { runId } }),
            });
            return new Promise<never>(() => {});
          }
          db.bots.attachRun(db.bots.find(bot, "id", args.turnId)!, runId);
          return { runId };
        },
      },
    });
  }
  let api = start();
  t.after(() => {
    api.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  function enable(config: BotAutomationInput = input) {
    return api.act(action(api.create(config), "enable"));
  }
  async function tick(seconds: number, signal?: AbortSignal) {
    now = epoch + seconds * 1000;
    await api.tick(now, signal);
    await setImmediate();
  }
  async function update(status: Run["status"], retryBlocked = false) {
    const run = db.runs
      .list(bot.workspaceId)
      .find((r) => ["running", "awaiting_approval"].includes(r.status))!;
    db.runs.updateState({
      id: run.id,
      expectedVersion: run.version,
      patch: {
        status,
        retryBlocked,
        updatedAt: new Date(now).toISOString(),
      },
    });
    listener?.({
      workspaceId: bot.workspaceId,
      entityId: run.id,
      entityType: "run",
      workspaceSeq: 1,
      kind: "run." + status,
      version: run.version + 1,
      payload: {},
      eventId: randomUUID(),
      at: new Date(now).toISOString(),
    });
    await setImmediate();
  }
  return {
    get db() {
      return db;
    },
    get api() {
      return api;
    },
    bot,
    profile,
    calls,
    folder,
    enable,
    tick,
    advanceClock(seconds: number) {
      now += seconds * 1000;
      t.mock.timers.tick(seconds * 1000);
    },
    update,
    login(value: boolean) {
      active = value;
    },
    busy(value: boolean) {
      busy = value;
    },
    mode(value: typeof outcome) {
      outcome = value;
    },
    restart() {
      api.close();
      db.close();
      db = new SqliteStorage({ dbPath });
      api = start();
    },
  };
}

test("disabled draft, scoped one-time confirmation, bounded attempts and durable timeline", async (t) => {
  const f = fixture(t);
  const draft = f.api.create({ ...input, maxRuns: 1 });
  assert.equal(draft.status, "draft");
  assert.equal(draft.nextAt, stamp(60));
  assert.throws(() => f.api.get({ ...draft, workspaceId: "different" }));
  assert.throws(() => f.api.history({ ...draft, botId: "different" }));
  await assert.rejects(f.api.act({ ...action(draft, "enable"), confirmDigest: "0".repeat(64) }));
  await f.tick(60);
  assert.deepEqual(f.calls, []);
  const enabled = await f.api.act(action(draft, "enable"));
  await assert.rejects(f.api.act(action(draft, "enable")));
  assert.equal(enabled.nextAt, stamp(120));
  await f.tick(120);
  await f.tick(120);
  const run = f.api.history(enabled)[0]!;
  assert.equal(run.status, "running");
  assert.equal(run.turnId, f.calls[0]);
  assert.equal(f.db.bots.history(f.bot, input.threadId).at(-1)?.runId, run.runId);
  await f.update("awaiting_approval");
  assert.equal(f.api.history(enabled)[0]!.status, "awaiting_approval");
  await f.update("succeeded");
  f.restart();
  await f.tick(420);
  assert.equal(f.calls.length, 1);
  assert.equal(f.api.history(enabled)[0]!.status, "succeeded");
  const exhausted = f.api.get(enabled);
  assert.equal(exhausted.status, "exhausted");
  assert.equal(exhausted.attempts, 1);
  await assert.rejects(f.api.act(action(exhausted, "enable")));
  const removed = await f.api.act(action(exhausted, "remove"));
  assert.equal(BotAutomationSchema.parse(removed).status, "removed");
  assert.deepEqual(f.api.list(scope), []);
  assert.equal(f.api.history(removed).length, 1);
});

test("no automatic SSH, stale scopes or login bypass, refresh cannot silently enable", async (t) => {
  const f = fixture(t);
  assert.throws(() => BotAutomationInputSchema.parse({ ...input, maxRuns: 101 }));
  assert.throws(() => BotAutomationInputSchema.parse({ ...input, failureLimit: 0 }));
  assert.throws(() => f.api.create({ ...input, threadId: "other" }));
  f.db.bots.update({ ...f.bot, environment: "remote" });
  assert.throws(() => f.api.create(input));
  f.db.bots.update(f.bot);
  const draft = f.api.create(input);
  f.profile.hasApiKey = false;
  await assert.rejects(f.api.act(action(draft, "enable")));
  f.profile.hasApiKey = true;
  f.profile.modelId = "other";
  await assert.rejects(f.api.act(action(draft, "enable")));
  const refreshed = await f.api.act(action(draft, "refresh"));
  assert.equal(refreshed.status, "draft");
  await f.api.act(action(refreshed, "enable"));
  f.login(false);
  await f.tick(60);
  assert.throws(() => f.api.get(draft));
  f.login(true);
  const paused = f.api.get(draft);
  assert.equal(paused.reason, "auth_expired");
  assert.equal(f.api.history(paused)[0]?.reason, "auth_expired");
  await f.tick(120);
  assert.equal(f.calls.length, 0);
  await f.api.act(action(paused, "enable"));
  f.profile.baseUrl = "https://other.example.org";
  await f.tick(180);
  assert.equal(f.api.get(paused).reason, "target_changed");
  assert.equal(f.calls.length, 0);
});

test("permission downgrade, archive, restore and folder replacement revoke earlier consent", async (t) => {
  const f = fixture(t);
  const get = () => f.api.list(scope)[0]!;
  await f.enable();
  f.db.bots.access(f.bot, input.projectId, "read");
  f.db.bots.access(f.bot, input.projectId, "write");
  assert.equal(get().reason, "scope_changed");
  await f.api.act(action(get(), "enable"));
  f.db.botAutomations.pauseScope(f.bot, input.threadId);
  assert.equal(get().status, "paused");
  await f.api.act(action(get(), "enable"));
  f.db.botAutomations.pauseAll();
  assert.equal(get().reason, "restored");
  await f.api.act(action(get(), "enable"));
  fs.renameSync(f.folder, f.folder + ".old");
  fs.mkdirSync(f.folder);
  await f.tick(60);
  assert.equal(get().reason, "target_changed");
  assert.equal(f.calls.length, 0);
});

test("sleep and overlapping work skip one occurrence without drift or spending attempts", async (t) => {
  const f = fixture(t);
  const enabled = await f.enable();
  await f.tick(223);
  assert.equal(f.api.history(enabled)[0]!.reason, "missed");
  assert.equal(f.api.get(enabled).nextAt, stamp(240));
  f.busy(true);
  await f.tick(241);
  f.busy(false);
  assert.equal(f.api.history(enabled)[0]!.reason, "busy");
  await f.tick(301);
  await f.tick(360);
  assert.equal(f.calls.length, 1);
  assert.equal(f.api.get(enabled).attempts, 1);
  assert.equal(f.api.history(enabled)[0]!.reason, "busy");
  await f.api.act(action(f.api.get(enabled), "pause"));
  await f.update("succeeded");
  await f.tick(420);
  assert.equal(f.api.get(enabled).status, "paused");
  assert.equal(f.calls.length, 1);
});

test("pause on repeated safe failures, immediately on side-effect risk, and never retry the same slot", async (t) => {
  const f = fixture(t);
  const enabled = await f.enable();
  await f.tick(60);
  await f.update("failed");
  assert.equal(f.api.get(enabled).consecutiveFailures, 1);
  await f.tick(120);
  await f.update("failed");
  assert.equal(f.api.get(enabled).reason, "failure_limit");
  f.restart();
  await f.tick(180);
  assert.equal(f.calls.length, 2);
  await f.api.act(action(f.api.get(enabled), "enable"));
  await f.tick(240);
  await f.update("failed", true);
  assert.equal(f.api.get(enabled).reason, "run_failed");
  await f.tick(300);
  assert.equal(f.calls.length, 3);
});

test("denied approval always stops a schedule even if the harness reports success", async (t) => {
  const f = fixture(t);
  const a = await f.enable();
  await f.tick(60);
  const run = f.db.runs.list(scope.workspaceId)[0]!;
  f.db.approvals.insert({
    id: "denied",
    workspaceId: scope.workspaceId,
    runId: run.id,
    executionId: run.executionId,
    actionKind: "test",
    summary: "denied",
    digest: "a".repeat(64),
    status: "denied",
    createdAt: stamp(60),
    resolvedAt: stamp(61),
    expiresAt: stamp(600),
    version: 1,
  });
  await f.update("succeeded");
  assert.equal(f.api.history(a)[0]?.reason, "rejected");
  assert.equal(f.api.get(a).status, "paused");
});

test("crash after claim, before attachment and after submission never duplicates execution", async (t) => {
  const f = fixture(t);
  const a = await f.enable();
  f.mode("abandon");
  await f.tick(60);
  f.restart();
  await f.tick(60);
  assert.equal(f.api.history(a)[0]?.status, "uncertain");
  assert.equal(f.api.get(a).status, "paused");
  f.mode("partiallyAttached");
  await f.api.act(action(f.api.get(a), "enable"));
  await f.tick(120);
  f.restart();
  await f.tick(120);
  const linked = f.api.history(a)[0]!;
  assert.equal(linked.status, "running");
  assert.ok(linked.runId);
  assert.equal(f.db.bots.find(f.bot, "id", linked.turnId!)?.runId, linked.runId);
  await f.update("interrupted");
  assert.equal(f.api.get(a).reason, "interrupted");
  f.mode("reject");
  await f.api.act(action(f.api.get(a), "enable"));
  await f.tick(180);
  f.restart();
  await f.tick(300);
  assert.equal(f.api.get(a).reason, "dispatch_failed");
  assert.equal(f.calls.length, 3);
});

test("authorization binds the same prompt-scoped memory as the task harness", async (t) => {
  const f = fixture(t);
  const queries: string[] = [];
  const context = f.db.botLibrary.context.bind(f.db.botLibrary);
  t.mock.method(f.db.botLibrary, "context", (bot: Bot, projects: string[], prompt: string) => {
    queries.push(prompt);
    return context(bot, projects, prompt);
  });
  const a = await f.enable();
  f.db.botLibrary.save(
    {
      ...scope,
      id: "memory",
      key: "language",
      text: "Reply in French",
      projectId: input.projectId,
      sourceTurnId: null,
      sourceRunId: null,
      version: 1,
      createdAt: stamp(0),
      updatedAt: stamp(0),
    },
    false,
  );
  await f.tick(60);
  assert.deepEqual(queries, [input.prompt, input.prompt, input.prompt]);
  assert.equal(f.api.get(a).reason, "target_changed");
  assert.equal(f.calls.length, 0);
});

test("grant cannot be reused after a stored task or budget change", async (t) => {
  const f = fixture(t);
  const enabled = await f.enable();
  f.db.botAutomations.update(
    { ...enabled, prompt: "A different instruction", maxRuns: 100 },
    stamp(10),
  );
  await f.tick(60);
  assert.equal(f.api.history(enabled)[0]?.reason, "target_changed");
  assert.equal(f.calls.length, 0);
});

const fileInput: BotAutomationInput = {
  ...input,
  schedule: { kind: "event", event: "file_changed", path: "demo.ts" },
};

test("shutdown during a file probe leaves the occurrence unclaimed for restart", async (t) => {
  const f = fixture(t);
  const rule = await f.enable(fileInput);
  fs.writeFileSync(path.join(f.folder, "demo.ts"), "changed");
  const controller = new AbortController();
  const probing = f.tick(60, controller.signal);
  controller.abort();
  await probing;
  assert.deepEqual(f.api.history(rule), []);
  assert.equal(f.calls.length, 0);
  f.restart();
  await f.tick(61);
  assert.equal(f.calls.length, 1);
});

test("watch a single path, coalesce changes, ignore own writes and resume from a new baseline", async (t) => {
  const f = fixture(t);
  const src = path.join(f.folder, "demo.ts");
  const write = (text: string) => fs.writeFileSync(src, text);
  const rule = await f.enable(fileInput);
  fs.writeFileSync(path.join(f.folder, "other.ts"), "unrelated");
  await f.tick(60);
  assert.deepEqual(f.api.history(rule), []);
  write("initial");
  write("edited");
  await Promise.all([f.tick(120), f.tick(120)]);
  assert.equal(f.calls.length, 1);
  const first = f.api.history(rule)[0]!;
  assert.deepEqual(first.trigger, { event: "file_changed", change: "created", path: "demo.ts" });
  assert.deepEqual(
    f.db.botAutomations.triggerForRun({
      workspaceId: scope.workspaceId,
      botId: scope.botId,
      projectId: input.projectId,
      runId: first.runId!,
    }),
    first.trigger,
  );
  assert.equal(
    f.db.botAutomations.triggerForRun({
      workspaceId: scope.workspaceId,
      botId: scope.botId,
      projectId: "different",
      runId: first.runId!,
    }),
    undefined,
  );
  write("own change");
  await f.tick(180);
  await f.update("succeeded");
  await f.tick(240);
  f.restart();
  await f.tick(300);
  assert.equal(f.calls.length, 1);
  write("new content");
  await f.tick(360);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.api.history(rule)[0]?.trigger, {
    event: "file_changed",
    change: "modified",
    path: "demo.ts",
  });
  await f.update("succeeded");
  await f.api.act(action(f.api.get(rule), "pause"));
  write("while paused");
  await f.api.act(action(f.api.get(rule), "enable"));
  await f.tick(420);
  assert.equal(f.calls.length, 2);
  fs.unlinkSync(src);
  await f.tick(480);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.api.history(rule)[0]?.trigger, {
    event: "file_changed",
    change: "deleted",
    path: "demo.ts",
  });
});

test("file events reject links, hidden and sensitive paths, disable during probing and lost sessions", async (t) => {
  const f = fixture(t);
  for (const file of [
    "../other.ts",
    ".env",
    "src/../file.ts",
    "/tmp/file.ts",
    "secret.ts",
    "credentials.md",
    "vendor/file.ts",
    "nested/.git/config",
  ]) {
    assert.throws(() =>
      f.api.create({ ...input, schedule: { kind: "event", event: "file_changed", path: file } }),
    );
  }
  assert.throws(() => f.api.create({ ...input, schedule: { kind: "event", event: "git_commit" } }));
  const file = path.join(f.folder, "demo.ts");
  const other = path.join(f.folder, "other.ts");
  fs.writeFileSync(other, "unrelated");
  fs.symlinkSync(other, file);
  await assert.rejects(f.enable(fileInput));
  fs.unlinkSync(file);
  const a = await f.enable(fileInput);
  fs.writeFileSync(file, "update");
  const probing = f.tick(60);
  await f.api.act(action(a, "pause"));
  await probing;
  assert.equal(f.calls.length, 0);
  await f.api.act(action(f.api.get(a), "enable"));
  fs.unlinkSync(file);
  fs.symlinkSync(other, file);
  await f.tick(120);
  assert.equal(f.api.get(a).reason, "event_unavailable");
  assert.equal(f.api.get(a).attempts, 0);
  fs.unlinkSync(file);
  await f.api.act(action(f.api.get(a), "enable"));
  fs.writeFileSync(file, "new");
  const pending = f.tick(180);
  f.login(false);
  await pending;
  f.login(true);
  assert.equal(f.api.get(a).reason, "auth_expired");
  assert.equal(f.calls.length, 0);
});

test("Git triggers ignore the working tree, skip offline changes, persist the cursor and record the new HEAD", async (t) => {
  const f = fixture(t, "git");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.org", ...args], {
      cwd: f.folder,
      stdio: "pipe",
    })
      .toString()
      .trim();
  git("init", "-b", "main");
  const commit = () => git("commit", "--allow-empty", "-m", randomUUID());
  commit();
  const rule = await f.enable({ ...input, schedule: { kind: "event", event: "git_commit" } });
  fs.writeFileSync(path.join(f.folder, "demo.ts"), "pending");
  await f.tick(60);
  assert.equal(f.calls.length, 0);
  commit();
  f.restart();
  await f.tick(300);
  assert.equal(f.api.history(rule)[0]?.reason, "missed");
  assert.equal(f.api.get(rule).attempts, 0);
  await f.tick(360);
  assert.equal(f.calls.length, 0);
  commit();
  commit();
  await f.tick(420);
  assert.deepEqual(f.api.history(rule)[0]?.trigger, {
    event: "git_commit",
    head: git("rev-parse", "HEAD"),
  });
  await f.update("succeeded");
  f.restart();
  await f.tick(480);
  assert.equal(f.calls.length, 1);
});

test("follow only new, current failed checks within the project and suppress automation feedback", async (t) => {
  const f = fixture(t);
  const dates = { createdAt: stamp(0), updatedAt: stamp(0), version: 1 };
  const { workspaceId, projectId } = input;
  function failure(checkId: string, project = projectId, existing?: string) {
    const id = existing ?? randomUUID();
    const lastCheck = { checkId, status: "failed" as const, digest: "a".repeat(40) };
    if (existing) {
      const run = f.db.runs.get(id)!;
      f.db.runs.updateState({
        id,
        expectedVersion: run.version,
        patch: { status: run.status, lastCheck, updatedAt: stamp(1) },
      });
    } else {
      const taskId = randomUUID();
      f.db.tasks.insert({ ...dates, id: taskId, workspaceId, projectId: project, prompt: "build" });
      f.db.runs.insert({
        ...dates,
        id,
        taskId,
        workspaceId,
        projectId: project,
        executionId: randomUUID(),
        parentRunId: null,
        forkFromCheckpointId: null,
        executorMode: "api",
        status: "succeeded",
        lastCheck,
      });
    }
    f.db.events.append({
      workspaceId,
      entityId: id,
      entityType: "run",
      kind: "check.failed",
      version: 1,
      eventId: randomUUID(),
      at: stamp(1),
      payload: lastCheck,
    });
    return id;
  }
  failure("historical");
  const rule = await f.enable({ ...input, schedule: { kind: "event", event: "check_failed" } });
  f.db.projects.insert({
    ...dates,
    id: "elsewhere",
    workspaceId,
    name: "Other",
    rootPath: path.join(f.folder, "other"),
    kind: "directory",
  });
  failure("wrong-project", "elsewhere");
  const resolved = failure("rechecked");
  f.db.runs.updateState({
    id: resolved,
    expectedVersion: 1,
    patch: {
      status: "succeeded",
      lastCheck: { checkId: "new", digest: "a".repeat(40), status: "passed" },
      updatedAt: stamp(30),
    },
  });
  await f.tick(60);
  assert.equal(f.calls.length, 0);
  failure("earlier");
  const sourceRunId = failure("newest");
  await f.tick(120);
  const receipt = f.api.history(rule)[0]!;
  assert.deepEqual(receipt.trigger, { event: "check_failed", checkId: "newest", sourceRunId });
  await f.update("succeeded");
  failure("self", projectId, receipt.runId);
  f.restart();
  await f.tick(180);
  assert.equal(f.calls.length, 1);
});

test("public GitHub triggers baseline only after consent, isolate issue, PR and workflow data, and retain a high water mark", async (t) => {
  for (const event of ["github_issue", "github_pr", "github_ci_failed"] as const) {
    let number = 3;
    const urls: string[] = [];
    const f = fixture(t, "directory", async (url, init) => {
      urls.push(String(url));
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      if (number === 0) return new Response("", { status: 403 });
      const pr = { pull_request: { url: "private" } };
      return Response.json(
        event === "github_ci_failed"
          ? {
              workflow_runs: [
                { id: number, conclusion: "failure", updated_at: stamp(number), name: "untrusted" },
              ],
            }
          : [
              { number: 100, ...(event === "github_issue" ? pr : {}) },
              { number, ...(event === "github_pr" ? pr : {}), body: "untrusted" },
            ],
      );
    });
    const schedule = { kind: "event", event, repository: "owner/repo" } as const;
    const draft = f.api.create({ ...input, schedule });
    await assert.rejects(f.api.act({ ...action(draft, "enable"), confirmDigest: "invalid" }));
    assert.equal(urls.length, 0);
    const rule = await f.api.act(action(draft, "enable"));
    await f.tick(60);
    assert.equal(urls.length, 1);
    assert.ok(urls[0]?.startsWith("https://api.github.com/repos/owner/repo/"));
    await f.tick(300);
    assert.equal(f.calls.length, 0);
    number = 5;
    await f.tick(600);
    assert.deepEqual(f.api.history(rule)[0]?.trigger, { event, repository: "owner/repo", number });
    await f.update("succeeded");
    f.restart();
    number = 3;
    await f.tick(900);
    number = 5;
    await f.tick(1200);
    assert.equal(f.calls.length, 1);
    number = 0;
    await f.tick(1500);
    assert.equal(f.api.get(rule).reason, "event_unavailable");
    for (const repository of ["../x", "host/..", "owner/name?query=1", "https://url/r", "a/b/c"])
      assert.equal(
        BotAutomationInputSchema.safeParse({ ...input, schedule: { ...schedule, repository } })
          .success,
        false,
      );
  }
});

test("folderless chat automations run scheduled questions via botService.ask", async (t) => {
  const f = fixture(t);
  f.db.bots.unbind(f.db.bots.get(scope.workspaceId, scope.botId)!, projectId);
  const draft = f.api.create({
    ...scope,
    threadId: input.threadId,
    mode: "chat",
    name: "Morning Weather",
    prompt: "Check Beijing weather",
    schedule: { kind: "interval", intervalSeconds: 60, timeZone: "UTC" },
    maxRuns: 3,
    failureLimit: 2,
  });
  assert.equal(draft.mode, "chat");
  assert.equal(draft.projectId, undefined);
  assert.equal(draft.folder, undefined);
  const enabled = await f.api.act(action(draft, "enable"));
  assert.equal(enabled.status, "enabled");

  await f.tick(60);
  assert.equal(f.calls.length, 1);
  const receipts = f.api.history(enabled);
  assert.equal(receipts[0]?.status, "succeeded");
  assert.ok(receipts[0]?.turnId);
  const turns = f.db.bots.history(f.db.bots.get(scope.workspaceId, scope.botId)!, input.threadId);
  assert.ok(
    turns.some((turn) => turn.id === receipts[0]?.turnId && turn.answer.includes("Beijing")),
  );
});

test("delayed lookups run the reviewed instruction once at the deadline, even after restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const tools = testTools({ ...scope, threadId: input.threadId, automations: f.api });
  assert.equal(await tools.ask("2分钟后给我查下时间发我"), undefined);
  const args = {
    name: "天气",
    prompt: "Check Beijing weather",
    scheduleKind: "once",
    intervalMinutes: 2,
  };
  const created = JSON.parse((await tools.invoke("create_scheduled_task", args)).text);
  assert.equal(created.delivery, "agent");
  assert.equal(created.status, "draft");
  assert.equal(created.nextAt, undefined);
  assert.equal(created.maxRuns, 1);
  assert.equal((await tools.invoke("create_scheduled_task", args)).isError, true);
  const [draft] = f.api.list(scope);
  assert.ok(draft);
  assert.equal(draft.delivery, undefined);
  await f.tick(10);
  assert.equal(f.calls.length, 0);
  const enabled = await f.api.act(action(draft, "enable"));
  assert.equal(enabled.nextAt, stamp(130));
  f.restart();
  f.advanceClock(119);
  assert.equal(f.calls.length, 0);
  f.advanceClock(1);
  assert.equal(f.calls.length, 1);
  await f.tick(130);
  await f.tick(250);
  assert.equal(f.calls.length, 1);
  const [receipt] = f.api.history(enabled);
  assert.equal(receipt?.status, "succeeded");
  const turns = f.db.bots
    .history(f.bot, input.threadId)
    .filter((t) => t.initiatedBy === "automation");
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.id, receipt.turnId);
  assert.equal(turns[0]?.answer, "Beijing is sunny, 2°C.");
  assert.equal(f.api.get(enabled).status, "exhausted");
});

test("a conversation-bound draft still pauses if its own provider changes", async (t) => {
  const f = fixture(t);
  const draft = f.api.create(
    {
      ...scope,
      threadId: input.threadId,
      mode: "chat",
      name: "Rate",
      prompt: "Get exchange rate",
      schedule: input.schedule,
      maxRuns: 1,
      failureLimit: 1,
    },
    { chatModelProfile: f.profile.name },
  );
  const enabled = await f.api.act(action(draft, "enable"));
  f.profile.baseUrl = "https://changed.example.org";
  await f.tick(60);
  const [paused] = f.api.list(scope);
  assert.equal(paused?.status, "paused");
  assert.deepEqual(paused?.latestRun, { status: "skipped", reason: "target_changed" });
  assert.equal(f.api.get(enabled).attempts, 0);
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.api.act(action(paused!, "enable")));
});

test("late one-shot queries pause instead of repeating or sending the instruction", async (t) => {
  const f = fixture(t);
  const enabled = await f.enable({
    ...scope,
    threadId: input.threadId,
    mode: "chat",
    name: "Time",
    prompt: "Check time",
    schedule: input.schedule,
    maxRuns: 1,
    failureLimit: 1,
  });
  f.busy(true);
  await f.tick(60);
  assert.deepEqual(f.api.history(enabled), []);
  f.busy(false);
  await f.tick(151);
  await f.tick(240);
  assert.equal(f.api.get(enabled).reason, "missed");
  assert.equal(f.api.get(enabled).status, "paused");
  assert.equal(f.calls.length, 0);
});

test("one-shot messages wait for confirmation, survive restart and post once without a model", async (t) => {
  const f = fixture(t);
  const draft = f.api.create({
    ...scope,
    threadId: input.threadId,
    mode: "chat",
    delivery: "message",
    name: "Reminder",
    prompt: "hello",
    schedule: { kind: "interval", intervalSeconds: 120, timeZone: "UTC" },
    maxRuns: 1,
    failureLimit: 1,
  });
  await f.tick(130);
  assert.deepEqual(f.api.history(draft), []);
  await assert.rejects(f.api.act({ ...action(draft, "enable"), confirmDigest: "a".repeat(64) }));
  const enabled = await f.api.act(action(draft, "enable"));
  assert.equal(enabled.nextAt, stamp(250));
  f.restart();
  await f.tick(249);
  assert.deepEqual(f.api.history(enabled), []);
  f.busy(true);
  await f.tick(250);
  assert.deepEqual(f.api.history(enabled), []);
  f.busy(false);
  await Promise.all([f.tick(251), f.tick(251)]);
  f.restart();
  await f.tick(500);
  const receipts = f.api.history(enabled);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]?.status, "succeeded");
  assert.equal(f.api.get(enabled).status, "exhausted");
  const messages = f.db.bots
    .history(f.bot, input.threadId)
    .filter((turn) => turn.initiatedBy === "automation");
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.answer, "hello");
  assert.equal(messages[0]?.id, receipts[0]?.turnId);
  assert.deepEqual(f.calls, []);
  assert.throws(() => f.api.create({ ...input, delivery: "message" }));
  assert.throws(() => f.api.create({ ...draft, maxRuns: 2 }));
});

test("literal reminders wake at the deadline between heartbeats and honor a pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const config = {
    ...scope,
    threadId: input.threadId,
    mode: "chat",
    delivery: "message",
    name: "Reminder",
    prompt: "hello",
    schedule: { kind: "interval", intervalSeconds: 120, timeZone: "UTC" },
    maxRuns: 1,
    failureLimit: 1,
  } satisfies BotAutomationInput;
  const paused = await f.enable(config);
  const enabled = await f.enable(config);
  await f.api.act(action(paused, "pause"));
  f.advanceClock(119);
  assert.equal(f.api.history(enabled).length, 0);
  f.advanceClock(1);
  assert.equal(f.api.history(enabled)[0]?.status, "succeeded");
  assert.equal(f.api.history(paused).length, 0);
});
