import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { Bot } from "@kipivo/protocol/domain";
import { SqliteStorage } from "@kipivo/storage";
import { createBotFolders } from "./bot-folders.js";
import { BotKnowledgeService } from "./bot-knowledge.js";

const now = Date.parse("2026-12-13T00:00:00.000Z");
const target = { workspaceId: "w", botId: "b", projectId: "p" };
const interval = 300000;
function fixture(t: TestContext, kind: "directory" | "git" = "directory") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-sync-")));
  const rootPath = path.join(root, "app"),
    state = path.join(root, "state");
  fs.mkdirSync(rootPath);
  fs.mkdirSync(state);
  const storage = new SqliteStorage({ dbPath: ":memory:" });
  const bot: Bot = {
    id: "b",
    workspaceId: "w",
    avatar: "",
    createdAt: new Date(now).toISOString(),
    name: "Helper",
    instructions: "",
    memory: "",
    skills: [],
    folders: [],
    environment: "local",
    modelProfile: "default",
  };
  const dates = { createdAt: bot.createdAt, updatedAt: bot.createdAt, version: 1 };
  storage.workspaces.insert({ ...dates, id: bot.workspaceId, name: "Workspace" });
  storage.bots.insert(bot);
  storage.projects.insert({ ...dates, id: "p", workspaceId: "w", name: "App", rootPath, kind });
  storage.bots.bind(bot, "p", "read");
  let active = true;
  const options = {
    storage,
    nowMs: () => now,
    folders: createBotFolders(state),
    active: () => active,
  };
  const service = new BotKnowledgeService(options);
  t.after(() => {
    service.close();
    storage.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], {
      cwd: rootPath,
      stdio: "pipe",
    });
  if (kind === "git") git("init", "-b", "main");
  const write = (text: string) => fs.writeFileSync(path.join(rootPath, "app.ts"), text);
  write("original");
  const index = () => service.list(target)[0]!;
  const watch = (enabled = true) => service.autoRefresh({ ...target, enabled });
  const search = async (query: string) => (await service.search({ ...target, query })).hits;
  return {
    service,
    storage,
    bot,
    watch,
    index,
    search,
    write,
    git,
    options,
    rootPath,
    signIn: (value: boolean) => {
      active = value;
    },
  };
}

test("auto-refresh is per grant, opt-in, rate limited, and detects added, edited and removed sources", async (t) => {
  const { service, index, storage, watch, search, write, rootPath } = fixture(t);
  assert.throws(() => watch());
  await service.build(target);
  assert.equal(index().nextCheckAt, null);
  assert.throws(() => service.autoRefresh({ ...target, botId: "other", enabled: true }));
  watch();
  const first = storage.botKnowledge.generation("p");
  await service.tick(now + interval);
  assert.equal(storage.botKnowledge.generation("p"), first);
  assert.equal(Date.parse(index().checkedAt), now + interval);
  assert.equal(Date.parse(index().indexedAt), now);
  write("changed");
  fs.writeFileSync(path.join(rootPath, "new.md"), "added");
  await service.tick(now + interval * 2 - 1);
  assert.equal(index().files, 1);
  await Promise.all([service.tick(now + interval * 2), service.tick(now + interval * 2)]);
  assert.equal(index().files, 2);
  assert.equal((await search("changed")).length, 1);
  assert.equal((await search("added")).length, 1);
  assert.equal(storage.botKnowledge.candidates("p", { query: "original", limit: 3 }).length, 0);
  fs.unlinkSync(path.join(rootPath, "app.ts"));
  await service.tick(now + interval * 3);
  assert.equal(index().files, 1);
  assert.equal(storage.botKnowledge.candidates("p", { query: "changed", limit: 3 }).length, 0);
  watch(false);
  await service.tick(now + interval * 4);
  assert.equal(index().nextCheckAt, null);
  assert.equal(Date.parse(index().checkedAt), now + interval * 3);
});

test("auto-refresh rechecks login and cancels publication on stop, unbind or shutdown", async (t) => {
  const { service, index, watch, storage, bot, write, signIn, options } = fixture(t);
  await service.build(target);
  signIn(false);
  assert.throws(() => watch());
  signIn(true);
  watch();
  write("changed");
  const before = index().revision;
  const run = service.tick(now + interval);
  signIn(false);
  await run;
  assert.equal(index().revision, before);
  await service.tick(now + interval);
  assert.equal(index().revision, before);
  signIn(true);
  const scanning = service.tick(now + interval);
  watch(false);
  await scanning;
  assert.equal(index().revision, before);
  assert.equal(index().nextCheckAt, null);
  watch();
  const stopping = service.tick(now + interval);
  service.close();
  await stopping;
  assert.equal(index().revision, before);
  const restarted = new BotKnowledgeService(options);
  await restarted.tick(now + interval);
  assert.notEqual(index().revision, before);
  const last = restarted.tick(now + interval * 2);
  storage.bots.unbind(bot, "p");
  await last;
  assert.equal(restarted.list(target).length, 0);
  restarted.close();
});

test("folder replacement and disabling the Bot require new consent", async (t) => {
  const { service, index, watch, storage, bot, rootPath, write } = fixture(t);
  await service.build(target);
  watch();
  storage.botKnowledge.pauseBot(bot);
  assert.equal(index().pausedReason, "bot_disabled");
  assert.equal(index().nextCheckAt, null);
  watch();
  fs.renameSync(rootPath, rootPath + "-old");
  fs.mkdirSync(rootPath);
  write("replaced");
  await service.tick(now + interval);
  assert.equal(index().pausedReason, "folder_changed");
  assert.equal(index().nextCheckAt, null);
  assert.throws(() => watch());
  assert.equal(storage.botKnowledge.candidates("p", { query: "replaced", limit: 3 }).length, 0);
  await service.build(target);
  assert.equal(index().nextCheckAt, null);
  assert.equal(index().pausedReason, null);
  watch();
  service.clear(target);
  assert.equal(storage.botKnowledge.due(new Date(now + interval).toISOString(), 8).length, 0);
});

test("Git skips an unchanged HEAD, advances citations on commit and pauses on scan failure", async (t) => {
  const { service, index, watch, git, search, write, rootPath } = fixture(t, "git");
  git("add", "app.ts");
  git("commit", "-m", "first");
  await service.build(target);
  watch();
  const first = index().revision;
  write("working");
  await service.tick(now + interval);
  assert.equal(index().revision, first);
  assert.equal((await search("working")).length, 0);
  git("commit", "-am", "second");
  await service.tick(now + interval * 2);
  assert.notEqual(index().revision, first);
  assert.equal((await search("working"))[0]?.revision, index().revision);
  fs.unlinkSync(path.join(rootPath, ".git", "HEAD"));
  await service.tick(now + interval * 3);
  assert.equal(index().nextCheckAt, null);
  assert.equal(index().pausedReason, "scan_failed");
});

test("semantic search matches bilingual concepts, learns local context and rechecks the source", async (t) => {
  const { service, write, rootPath } = fixture(t);
  write("authenticate(account)");
  fs.writeFileSync(path.join(rootPath, "database.ts"), "save rows");
  await service.build(target);
  const run = (mode: "semantic" | "hybrid" | "keyword") =>
    service.search({ ...target, query: "登录", mode });
  assert.deepEqual((await run("keyword")).hits, []);
  for (const mode of ["semantic", "hybrid"] as const)
    assert.deepEqual(
      (await run(mode)).hits.map((h) => h.path),
      ["app.ts"],
    );
  write("changed");
  assert.deepEqual(await run("semantic"), { hits: [], staleProjectIds: ["p"] });
  write("neptune cerulean");
  fs.writeFileSync(path.join(rootPath, "sibling.ts"), "cerulean");
  fs.writeFileSync(path.join(rootPath, "other.md"), "other");
  await service.build(target);
  const local = await service.search({ ...target, query: "neptune", mode: "semantic" });
  assert.deepEqual(
    local.hits.map((h) => h.path),
    ["app.ts", "sibling.ts"],
  );
});

test("graph connects decisions, verified documents, tasks and approved lessons without copying prompts", async (t) => {
  const { service, storage, bot, write } = fixture(t);
  const dates = { createdAt: bot.createdAt, updatedAt: bot.createdAt, version: 1 };
  storage.tasks.insert({ ...dates, ...target, id: "task", prompt: "private task prompt" });
  storage.runs.insert({
    ...dates,
    ...target,
    id: "run",
    taskId: "task",
    executionId: "exec",
    status: "succeeded",
    executorMode: "api",
    parentRunId: null,
    forkFromCheckpointId: null,
  });
  const turn = {
    ...target,
    id: "turn",
    threadId: "thread",
    requestId: "req",
    question: "private question",
    answer: "private answer",
    runId: null,
    projectIds: ["p"],
    createdAt: bot.createdAt,
    references: [],
  };
  storage.bots.append(turn);
  storage.bots.attachRun(turn, "run");
  storage.botLibrary.save(
    {
      ...dates,
      ...target,
      id: "lesson",
      sourceTurnId: null,
      sourceRunId: "run",
      text: "Use fixtures",
      key: null,
    },
    false,
  );
  await service.build(target);
  const api = service.links;
  const doc = (await api.graph(target)).nodes.find((n) => n.kind === "document")!.document!;
  const note = {
    kind: "decision" as const,
    text: "Enable auto-update",
    document: doc,
    taskId: "task",
  };
  await assert.rejects(api.addNote({ ...target, note: { ...note, taskId: "other" } }));
  await assert.rejects(
    api.addNote({ ...target, note: { ...note, document: { ...doc, path: "../app.ts" } } }),
  );
  const id = await api.addNote({ ...target, note });
  const graph = await api.graph(target);
  assert.deepEqual(
    graph.nodes.map((n) => n.kind),
    ["project", "document", "task", "experience", "decision"],
  );
  assert.doesNotMatch(JSON.stringify(graph), /private|original/);
  assert.equal(graph.edges.filter((e) => e.from === "note:" + id).length, 3);
  assert.ok(graph.edges.some((e) => e.from === "lesson:lesson" && e.to === "task:task"));
  write("updated");
  await assert.rejects(api.addNote({ ...target, note }));
  const stale = await api.graph(target);
  assert.ok(!stale.nodes.some((n) => n.kind === "document"));
  assert.ok(stale.nodes.find((n) => n.noteId === id)?.stale);
  assert.ok(api.forgetNote({ ...target, id }));
  assert.equal(api.forgetNote({ ...target, id }), false);
  const second = await api.addNote({
    ...target,
    note: { kind: "experience", text: "New experience" },
  });
  service.clear(target);
  await service.build(target);
  assert.ok(!(await api.graph(target)).nodes.some((n) => n.noteId === second));
});

async function collaboration(t: TestContext) {
  const ctx = fixture(t);
  const { service, bot, storage } = ctx;
  const dates = { createdAt: bot.createdAt, updatedAt: bot.createdAt, version: 1 };
  const member = { workspaceId: "member-ws", botId: "member" },
    other = { workspaceId: "other-ws", botId: "other" };
  for (const { workspaceId, botId } of [member, other]) {
    storage.workspaces.insert({ id: workspaceId, name: botId, ...dates });
    storage.bots.insert({ ...bot, id: botId, workspaceId, name: botId });
  }
  storage.botJobs.insert({
    ...target,
    ...dates,
    id: "job",
    status: "active",
    title: "Release",
    doneWhen: "Ready",
    reviewAt: null,
    parallelism: 1,
    notes: [],
    events: [],
    digest: "digest",
    steps: [
      {
        ...member,
        id: "step",
        kind: "review",
        prompt: "private prompt",
        dependsOn: [],
        botName: "member",
        environment: "local",
        modelProfile: "demo",
        provider: "demo",
        modelId: "demo",
        fingerprint: "fp",
        status: "queued",
        reason: null,
        retryBlocked: false,
        attempts: [],
        merged: false,
      },
    ],
  });
  const { revision } = await service.build(target);
  const options = { ...target, jobId: "job", recipientId: "member", revision };
  const invite = () => service.links.share(options);
  const accept = () => service.links.accept({ ...member, id: invite().id });
  return { ...ctx, api: service.links, member, other, invite, accept, options };
}
test("collaboration requires separate approval from both Bots and explicit read-only retrieval", async (t) => {
  const { service, api, member, other, invite, options, write, rootPath } = await collaboration(t);
  assert.deepEqual(
    api.partners(target).map((p) => p.recipientId),
    ["member"],
  );
  assert.throws(() => api.share({ ...options, recipientId: other.botId }));
  assert.throws(() => api.share({ ...options, revision: "older" }));
  const share = invite();
  const request = { ...member, id: share.id, query: "original" };
  assert.deepEqual(api.shares(other), []);
  assert.throws(() => api.accept({ ...other, id: share.id }));
  assert.throws(() => api.accept({ ...target, id: share.id }));
  await assert.rejects(service.sharedSearch(request));
  assert.ok(api.accept(request).accepted);
  assert.throws(() => api.revoke({ ...other, id: share.id }));
  await assert.rejects(service.sharedSearch({ ...request, ...other }));
  await assert.rejects(service.search({ ...request, projectIds: ["p"] }));
  await assert.rejects(api.graph({ ...target, ...member }));
  assert.deepEqual((await service.search(request)).hits, []);
  assert.equal((await service.sharedSearch(request)).hits[0]?.excerpt, "original");
  assert.ok(!JSON.stringify(api.shares(member)).includes(rootPath));
  write("new");
  assert.deepEqual((await service.sharedSearch(request)).hits, []);
  await service.build(target);
  assert.deepEqual(api.shares(member), []);
  await assert.rejects(service.sharedSearch({ ...request, query: "new" }));
});

test("revocation wins over in-flight shared reads and job or account changes invalidate consent", async (t) => {
  const { api, service, storage, member, accept, signIn, bot } = await collaboration(t);
  const query = () => ({ ...member, id: accept().id, query: "original" });
  const request = query();
  const pending = service.sharedSearch(request);
  assert.ok(api.revoke({ ...target, id: request.id }));
  await assert.rejects(pending);
  assert.ok(api.revoke(query()));
  const authenticated = query();
  const reading = service.sharedSearch(authenticated);
  signIn(false);
  await assert.rejects(reading);
  signIn(true);
  const user = storage.bots.get(member.workspaceId, member.botId)!;
  storage.botLibrary.setDisabled(user, true);
  storage.botLibrary.setDisabled(user, false);
  await assert.rejects(service.sharedSearch(authenticated));
  const previous = query();
  const job = storage.botJobs.get("job")!;
  storage.botJobs.update({ ...job, status: "paused", version: 2 });
  assert.deepEqual(api.partners(target), []);
  storage.botJobs.update({ ...job, version: 3 });
  await assert.rejects(service.sharedSearch(previous));
  const active = query();
  storage.bots.unbind(bot, "p");
  await assert.rejects(service.sharedSearch(active));
  assert.deepEqual(api.shares(member), []);
});

test("an interrupted refresh does not publish or pause a knowledge index", async (t) => {
  const { service, watch, index, write, search } = fixture(t);
  await service.build(target);
  watch();
  const before = index();
  write("updated");
  const controller = new AbortController();
  const refresh = service.tick(now + interval, controller.signal);
  controller.abort();
  await refresh;
  assert.deepEqual(index(), before);
  await service.tick(now + interval);
  assert.equal((await search("updated")).length, 1);
});
