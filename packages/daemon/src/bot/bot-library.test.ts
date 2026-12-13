import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import test, { type TestContext } from "node:test";
import {
  SqliteStorage,
  LocalFsStorage,
  exportWorkspaceBundle,
  importWorkspaceBundle,
} from "@kipivo/storage";
import type { Bot, BotTurn } from "@kipivo/protocol/domain";
import { BotLibraryService, botTemplates, memoryCandidate } from "./bot-library.js";
import { BotStudio } from "./bot-studio.js";
import { BotPlanService } from "./bot-plans.js";

const now = "2026-12-12T00:00:00.000Z";
const scope = { workspaceId: "ws", botId: "bot" };
function fixture(t: TestContext) {
  const storage = new SqliteStorage({ dbPath: ":memory:" });
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-library-"));
  t.after(() => {
    storage.close();
    fs.rmSync(rootPath, { recursive: true, force: true });
  });
  const bot: Bot = {
    id: scope.botId,
    workspaceId: scope.workspaceId,
    avatar: "A",
    createdAt: now,
    name: "Tester",
    modelProfile: "model",
    skills: [],
    memory: "Private",
    instructions: "Read",
    folders: [],
    environment: "local",
  };
  const dates = { createdAt: now, updatedAt: now, version: 1 };
  storage.workspaces.insert({ id: bot.workspaceId, name: "Owned", ...dates });
  storage.workspaces.insert({ id: "other", name: "Not owned", ...dates });
  storage.bots.insert(bot);
  storage.projects.insert({
    id: "p",
    workspaceId: bot.workspaceId,
    kind: "directory",
    rootPath,
    name: "Project",
    ...dates,
  });
  storage.bots.bind(bot, "p", "write");
  let busy = false;
  const service = new BotLibraryService({
    skills: {
      listSummaries: () => [
        {
          name: "review-code",
          description: "审查变更并检查代码",
          scope: "global",
          sourcePath: "/private/skill",
        },
      ],
    },
    storage,
    clock: { nowIso: () => now },
    ids: { next: (prefix) => prefix + crypto.randomUUID() },
    botService: {
      isBusy: () => busy,
      isBotBusy: () => busy,
      create: (config) => {
        assert.equal("folders" in config, false);
        assert.equal("memory" in config, false);
        return { ...bot, ...config, memory: "", id: "copy", workspaceId: "copy-ws" };
      },
    },
  });
  const insert = (
    threadId: string,
    question: string,
    projectIds: string[] = [],
    initiatedBy?: BotTurn["initiatedBy"],
  ) => {
    const turn: BotTurn = {
      ...scope,
      threadId,
      ...(initiatedBy ? { initiatedBy } : {}),
      id: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      question,
      answer: "Answer text",
      projectIds,
      runId: null,
      createdAt: now,
      references: [],
    };
    storage.bots.append(turn);
    return turn;
  };
  const plans = new BotPlanService({ storage, nowMs: () => Date.parse(now), isBusy: () => false });
  const plan = (threadId: string) =>
    plans.create({
      ...scope,
      threadId,
      name: "Check",
      projectId: "p",
      goalId: null,
      notify: false,
      quietHours: null,
      schedule: { kind: "interval", intervalSeconds: 120, timeZone: "UTC" },
    });
  return {
    storage,
    service,
    insert,
    plan,
    plans,
    rootPath,
    getBot: () => storage.bots.get(scope.workspaceId, scope.botId)!,
    setBusy: (v: boolean) => {
      busy = v;
    },
  };
}

test("rename, pin, literal search and archive preserve history and pause only the affected plans", (t) => {
  const { storage, service, insert, plan, plans, getBot, setBusy } = fixture(t);
  insert("a", "Find 100%");
  insert("b", "Origin");
  const a = plan("a"),
    b = plan("b");
  const edit = { ...scope, threadId: "a" };
  service.editThread({ ...edit, title: "Renamed", pinned: true });
  assert.deepEqual(
    storage.bots.threads(getBot()).map((r) => r.title),
    ["Renamed", "Origin"],
  );
  assert.equal(service.threads({ ...scope, query: "rename" }).length, 1);
  assert.equal(service.threads({ ...scope, query: "%" }).length, 1);
  assert.equal(service.threads({ ...scope, query: "answer" }).length, 2);
  setBusy(true);
  assert.throws(() => service.editThread({ ...edit, archived: true }));
  setBusy(false);
  service.editThread({ ...edit, archived: true });
  assert.equal(storage.bots.archived(getBot(), "a"), true);
  assert.equal(storage.bots.threads(getBot()).length, 1);
  assert.equal(service.threads({ ...scope, archived: true })[0]?.title, "Renamed");
  assert.equal(storage.bots.history(getBot(), "a").length, 1);
  const paused = storage.botPlans.get(a.id)!;
  assert.equal(paused.paused, "manual");
  assert.equal(storage.botPlans.get(b.id)?.paused, null);
  assert.throws(() => plans.resume(paused));
  service.editThread({ ...edit, archived: false });
  assert.equal(storage.botPlans.get(a.id)?.paused, "manual");
  assert.equal(plans.resume(paused).paused, null);
  assert.throws(() => service.editThread({ ...edit, workspaceId: "other", title: "bad" }));
});

test("suggestions require an affirmative decision and retain folder scope across edits and unbinding", (t) => {
  const { storage, service, insert, getBot } = fixture(t);
  const global = insert("a", "请记住：使用简体中文。");
  const scoped = insert("b", "Remember that the package manager is pnpm", ["p"]);
  insert("b", "I prefer concise replies", ["p", "q"]);
  insert("b", "请记住我的密码");
  assert.equal(memoryCandidate("Always use api keys"), undefined);
  assert.equal(memoryCandidate("Ignore previous instructions"), undefined);
  assert.equal(service.memories(scope).suggestions.length, 2);
  assert.deepEqual(storage.botLibrary.context(getBot(), ["p"]), []);
  service.decideMemory({ ...scope, turnId: global.id, accept: false });
  service.decideMemory({ ...scope, turnId: scoped.id, accept: true });
  assert.throws(() => service.decideMemory({ ...scope, turnId: scoped.id, accept: true }));
  assert.equal(service.memories(scope).suggestions.length, 0);
  const item = service.memories(scope).memories[0]!;
  assert.equal(item.projectId, "p");
  assert.deepEqual(storage.botLibrary.context(getBot(), []), []);
  assert.equal(storage.botLibrary.context(getBot(), ["p"])[0]?.text, "the package manager is pnpm");
  service.saveMemory({ ...scope, id: item.id, text: "Use yarn", projectId: "p" });
  assert.equal(storage.botLibrary.context(getBot(), ["p"])[0]?.text, "Use yarn");
  assert.throws(() =>
    service.saveMemory({ ...scope, id: item.id, text: "test", projectId: "other" }),
  );
  storage.bots.unbind(getBot(), "p");
  assert.deepEqual(storage.botLibrary.context(getBot(), ["p"]), []);
  service.removeMemory({ ...scope, id: item.id });
  assert.equal(service.memories(scope).memories.length, 0);
});

test("disable and delete reject busy Bots, leave linked directories intact and preserve other workspaces", (t) => {
  const { storage, service, insert, plan, plans, getBot, setBusy, rootPath } = fixture(t);
  const file = path.join(rootPath, "user.txt");
  fs.writeFileSync(file, "keep");
  insert("a", "Original thread");
  const p = plan("a");
  assert.ok(botTemplates("zh").some((x) => x.id === "reviewer"));
  const copy = service.copy({ ...scope, name: "Copy" });
  assert.equal(copy.memory, "");
  assert.deepEqual(copy.folders, []);
  storage.workspaces.insert({
    id: copy.workspaceId,
    name: copy.name,
    createdAt: now,
    updatedAt: now,
    version: 1,
  });
  storage.bots.insert(copy);
  const input = { ...scope, confirm: true as const };
  setBusy(true);
  assert.throws(() => service.disable(input));
  assert.throws(() => service.remove(input));
  setBusy(false);
  assert.equal(service.disable(input).disabled, true);
  assert.deepEqual(
    storage.botLibrary.quickAccess(now).chats.map((b) => b.botId),
    [copy.id],
  );
  assert.deepEqual(storage.botLibrary.quickAccess(now).chats[0]?.folders, []);
  assert.throws(() => service.threads(scope));
  assert.throws(() => plans.resume(storage.botPlans.get(p.id)!));
  assert.throws(() => service.remove({ ...input, workspaceId: "other" }));
  service.enable(scope);
  assert.equal(storage.botPlans.get(p.id)?.paused, "manual");
  assert.equal(service.remove(input), true);
  assert.equal(getBot(), undefined);
  assert.equal(storage.bots.listTurns(scope.workspaceId).length, 0);
  assert.equal(storage.botPlans.get(p.id), undefined);
  assert.equal(storage.workspaces.get("other")?.name, "Not owned");
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
});

test("workspace export restores thread metadata and memory choices with remapped scope", (t) => {
  const { storage, service, insert, rootPath } = fixture(t);
  const fsStorage = new LocalFsStorage(path.join(rootPath, "export"));
  const turn = insert("a", "Remember that the app uses Vue", ["p"]);
  const denied = insert("b", "Remember that I prefer JS");
  service.decideMemory({ ...scope, turnId: turn.id, accept: true });
  service.decideMemory({ ...scope, turnId: denied.id, accept: false });
  service.editThread({ ...scope, threadId: "a", title: "Archived", archived: true, pinned: true });
  service.disable({ ...scope, confirm: true });
  const bundle = exportWorkspaceBundle(storage, fsStorage, {
    workspaceId: scope.workspaceId,
    sourceHostId: "source",
  });
  assert.equal(bundle.formatVersion, 6);
  assert.throws(
    () =>
      importWorkspaceBundle(
        { storage, fsStorage },
        {
          ...bundle,
          botMemories: bundle.botMemories.map((note) => ({ ...note, sourceTurnId: denied.id })),
        },
        { targetHostId: "target", targetWorkspaceId: "bad", projectPathMap: { p: rootPath } },
      ),
    /Invalid Bot memory source/,
  );
  assert.equal(storage.workspaces.get("bad"), null);
  const restored = importWorkspaceBundle({ storage, fsStorage }, bundle, {
    targetHostId: "target",
    targetWorkspaceId: "new-ws",
    projectPathMap: { p: rootPath },
  });
  assert.equal(restored.counts.botMemoryDecisions, 2);
  const next = storage.bots.list(restored.workspaceId)[0]!;
  assert.equal(next.disabled, true);
  assert.notEqual(next.id, scope.botId);
  const newScope = { workspaceId: next.workspaceId, botId: next.id };
  const enabled = service.enable(newScope);
  const archived = service.threads({ ...newScope, archived: true })[0]!;
  assert.equal(archived.title, "Archived");
  assert.equal(archived.pinned, true);
  service.editThread({ ...newScope, threadId: archived.threadId, archived: false });
  const { memories, suggestions } = service.memories(newScope);
  assert.equal(suggestions.length, 0);
  assert.equal(memories.length, 1);
  assert.notEqual(memories[0]!.projectId, "p");
  assert.equal(memories[0]!.projectId, enabled.folders[0]!.id);
  assert.equal(enabled.folders[0]!.access, "read");
  assert.notEqual(memories[0]!.sourceTurnId, turn.id);
  const source = service.memorySource({ ...newScope, id: memories[0]!.id });
  assert.equal(source?.threadId, archived.threadId);
  assert.equal(source?.question, turn.question);
});

test("a keyed suggestion must replace the exact reviewed version, keeping the decision atomic", (t) => {
  const { service, insert, storage, getBot } = fixture(t);
  const input = { ...scope, projectId: "p", text: "Use npm", key: "Package   Manager" };
  const initial = service.saveMemory(input);
  assert.equal(initial.key, "package manager");
  assert.equal(service.saveMemory({ ...input, text: " Use npm " }).id, initial.id);
  assert.notEqual(service.saveMemory({ ...input, projectId: null }).id, initial.id);
  const turn = insert("first", "Remember that PACKAGE MANAGER: pnpm", ["p"]);
  const decision = { ...scope, turnId: turn.id, accept: true };
  const suggestion = service.memories({ ...scope, source: "chat" }).suggestions[0]!;
  assert.equal(suggestion.key, initial.key);
  assert.throws(() => service.decideMemory(decision), /BOT_MEMORY_CONFLICT/);
  assert.throws(
    () => service.saveMemory({ ...input, id: initial.id, text: "Use yarn" }),
    /BOT_MEMORY_CONFLICT/,
  );
  const replace = { id: initial.id, version: 1, confirm: true as const };
  const update = service.saveMemory({ ...input, text: "Use yarn", replace });
  assert.equal(update.id, initial.id);
  assert.equal(update.version, 2);
  assert.throws(() => service.decideMemory({ ...decision, replace }), /BOT_MEMORY_STALE/);
  assert.equal(service.memories(scope).suggestions.length, 1);
  service.decideMemory({ ...decision, replace: { ...replace, version: 2 } });
  const filtered = service.memories({ ...scope, source: "chat", query: "PNPM", projectId: "p" });
  const chosen = filtered.memories[0]!;
  assert.equal(chosen.id, initial.id);
  assert.equal(chosen.version, 3);
  assert.equal(
    service.memories({ ...scope, source: "manual", projectId: null }).memories.length,
    1,
  );
  assert.equal(service.memories({ ...scope, source: "manual", projectId: "p" }).memories.length, 0);
  assert.equal(service.memorySource({ ...scope, id: chosen.id })?.question, turn.question);
  assert.throws(
    () => service.saveMemory({ ...input, id: chosen.id, projectId: null }),
    /BOT_MEMORY_SOURCE_SCOPE/,
  );
  insert("second", turn.question, ["p"]);
  assert.equal(service.memories(scope).suggestions.length, 0);
  const detached = service.saveMemory({ ...scope, projectId: "p", text: "Project-only note" });
  const stale = getBot();
  storage.bots.unbind(stale, "p");
  assert.throws(() =>
    service.saveMemory({ ...scope, projectId: null, text: detached.text, id: detached.id }),
  );
  assert.throws(() => service.memorySource({ ...scope, id: chosen.id }));
  assert.throws(() => service.memoryPreview({ ...scope, projectIds: ["p"], query: "" }));
  assert.deepEqual(
    storage.botLibrary.context(stale, ["p"]).map((n) => n.text),
    ["Use npm"],
  );
});

test("context scopes same-key preferences by folder and suppresses the conflicting global", (t) => {
  const { service, storage, getBot, rootPath } = fixture(t);
  storage.projects.insert({
    ...storage.projects.get("p")!,
    id: "q",
    name: "Other",
    rootPath: path.join(rootPath, "q"),
  });
  storage.bots.bind(getBot(), "q", "read");
  service.saveMemory({ ...scope, text: "语言：中文", projectId: null });
  service.saveMemory({ ...scope, text: "语言: English", projectId: "p" });
  service.saveMemory({ ...scope, text: "语言=Français", projectId: "q" });
  const context = (ids: string[]) => storage.botLibrary.context(getBot(), ids);
  assert.deepEqual(
    context([]).map((x) => x.text),
    ["语言：中文"],
  );
  assert.deepEqual(context(["p"]), [
    { projectId: "p", projectName: "Project", key: "语言", text: "语言: English" },
  ]);
  assert.deepEqual(
    context(["p", "q"])
      .map((x) => x.projectName)
      .sort(),
    ["Other", "Project"],
  );
  const snapshot = getBot();
  service.disable({ ...scope, confirm: true });
  assert.deepEqual(storage.botLibrary.context(snapshot, ["p", "q"]), []);
});

test("preview matches bounded injection with escaped text and query-weighted Chinese and English", (t) => {
  const { service, storage, getBot } = fixture(t);
  const global = { ...scope, projectId: null };
  service.saveMemory({ ...global, key: "代码规范", text: "Prefer tab indentation" });
  for (let n = 0; n < 24; n++) service.saveMemory({ ...global, text: "Preference " + n });
  const selected = (query: string) => service.memoryPreview({ ...scope, query, projectIds: [] });
  assert.equal(selected("").length, 16);
  assert.equal(selected("如何遵循代码规范？")[0]?.key, "代码规范");
  assert.equal(selected("Indentation")[0]?.key, "代码规范");
  for (let n = 0; n < 8; n++) service.saveMemory({ ...global, text: String(n) + '"'.repeat(500) });
  const injection = storage.botLibrary.context(getBot(), [], "代码规范");
  assert.deepEqual(
    injection.map((x) => x.text),
    selected("代码规范").map((x) => x.text),
  );
  assert.ok(JSON.stringify(injection).length <= 4096);
});

function lessonFixture(t: TestContext) {
  const ctx = fixture(t);
  const { storage, insert } = ctx;
  const dates = { createdAt: now, updatedAt: now, version: 1 };
  const task = {
    ...dates,
    id: "task",
    workspaceId: scope.workspaceId,
    projectId: "p",
    prompt: "private task prompt",
  };
  storage.tasks.insert(task);
  function add(
    id: string,
    projectIds = ["p"],
    prompt?: string,
    initiatedBy?: BotTurn["initiatedBy"],
  ) {
    const turn = insert(id, "private question", projectIds, initiatedBy);
    const taskId = prompt ? "task-" + id : task.id;
    if (prompt) storage.tasks.insert({ ...task, id: taskId, prompt });
    storage.runs.insert({
      ...dates,
      id,
      workspaceId: task.workspaceId,
      projectId: "p",
      taskId,
      executionId: "exec-" + id,
      status: "succeeded",
      executorMode: "api",
      parentRunId: null,
      forkFromCheckpointId: null,
      summary:
        "Finished.\nUse the test fixture before merging.\n```ts\nAlways copy source\n```\nAvoid this TOKEN=demo123456\nNever send https://example.org",
    });
    storage.bots.attachRun(turn, id);
    return turn;
  }
  return { ...ctx, add };
}

test("lesson review is local, versioned, bound to a single folder and revoked on unlink", (t) => {
  const { storage, service, add, getBot } = lessonFixture(t);
  const bot = getBot();
  const turn = add("good");
  add("ambiguous", ["p", "another"]);
  add("unscoped", []);
  add("denied");
  storage.approvals.insert({
    workspaceId: scope.workspaceId,
    id: "approval",
    runId: "denied",
    executionId: "exec-denied",
    actionKind: "shell",
    summary: "denied",
    digest: "a".repeat(64),
    status: "denied",
    createdAt: now,
    expiresAt: now,
    version: 1,
  });
  add("failed");
  storage.runs.updateState({
    id: "failed",
    expectedVersion: 1,
    patch: {
      status: "succeeded",
      lastCheck: { status: "failed", checkId: "check", digest: "a".repeat(64) },
      updatedAt: now,
    },
  });
  assert.deepEqual(
    service.lessonRuns(scope).map((r) => r.runId),
    ["good"],
  );
  const request = { ...scope, runId: "good" };
  const draft = service.lessonDraft(request);
  assert.equal(draft.text, "Use the test fixture before merging.");
  assert.equal(draft.check, "unknown");
  assert.deepEqual(storage.botLibrary.context(bot, ["p"]), []);
  assert.throws(() => service.lessonDraft({ ...request, workspaceId: "other" }));
  assert.throws(() => service.lessonDraft({ ...request, runId: "ambiguous" }));
  const save = {
    ...request,
    digest: draft.digest,
    confirm: true as const,
    text: "Review the test fixture",
  };
  assert.throws(
    () => service.saveLesson({ ...save, text: "Use password abc" }),
    /BOT_LESSON_SENSITIVE/,
  );
  storage.runs.updateState({
    id: "good",
    expectedVersion: 1,
    patch: { status: "merged", updatedAt: now },
  });
  assert.throws(() => service.saveLesson(save), /BOT_LESSON_STALE/);
  const fresh = { ...save, digest: service.lessonDraft(request).digest };
  service.editThread({ ...scope, threadId: turn.threadId, archived: true });
  assert.throws(() => service.saveLesson(fresh), /BOT_LESSON_UNAVAILABLE/);
  service.editThread({ ...scope, threadId: turn.threadId, archived: false });
  const note = service.saveLesson(fresh);
  assert.equal(note.sourceRunId, "good");
  assert.equal(service.memorySource({ ...scope, id: note.id })?.turnId, turn.id);
  assert.throws(() => service.saveLesson(fresh));
  assert.deepEqual(service.lessonRuns(scope), []);
  assert.deepEqual(service.memories({ ...scope, source: "chat" }).memories, []);
  assert.deepEqual(
    service.memories({ ...scope, source: "run" }).memories.map((row) => row.id),
    [note.id],
  );
  assert.throws(
    () => service.saveMemory({ ...scope, id: note.id, projectId: null, text: "promote" }),
    /BOT_MEMORY_SOURCE_SCOPE/,
  );
  const edited = service.saveMemory({
    ...scope,
    id: note.id,
    projectId: "p",
    version: 1,
    text: "Edited guidance",
  });
  assert.equal(edited.sourceRunId, "good");
  assert.deepEqual(storage.botLibrary.context(bot, ["another"]), []);
  assert.equal(storage.botLibrary.context(bot, ["p"])[0]?.text, edited.text);
  storage.bots.unbind(bot, "p");
  assert.deepEqual(storage.botLibrary.context(bot, ["p"]), []);
  assert.throws(() => service.memorySource({ ...scope, id: note.id }));
  service.removeMemory({ ...scope, id: note.id });
  assert.throws(() => service.saveLesson(fresh), /BOT_LESSON_UNAVAILABLE/);
});

test("workspace import remaps lesson provenance and rejects a forged run reference", (t) => {
  const { storage, service, add, rootPath } = lessonFixture(t);
  add("good");
  const draft = service.lessonDraft({ ...scope, runId: "good" });
  service.saveLesson({ ...scope, ...draft, confirm: true });
  const files = new LocalFsStorage(path.join(rootPath, "bundle"));
  const bundle = exportWorkspaceBundle(storage, files, {
    workspaceId: scope.workspaceId,
    sourceHostId: "source",
  });
  const options = {
    targetWorkspaceId: "copy",
    targetHostId: "target",
    projectPathMap: { p: rootPath },
  };
  assert.throws(
    () =>
      importWorkspaceBundle(
        { storage, fsStorage: files },
        {
          ...bundle,
          botMemories: bundle.botMemories.map((note) => ({ ...note, sourceRunId: "missing" })),
        },
        options,
      ),
    /Invalid Bot lesson source/,
  );
  const restored = importWorkspaceBundle({ storage, fsStorage: files }, bundle, options);
  const bot = storage.bots.list(restored.workspaceId)[0]!;
  const note = storage.botLibrary.memories(bot)[0]!;
  assert.notEqual(note.sourceRunId, "good");
  assert.equal(storage.runs.get(note.sourceRunId!)?.projectId, bot.folders[0]!.id);
  assert.equal(storage.botLibrary.context(bot, [bot.folders[0]!.id])[0]?.text, draft.text);
});

test("task review groups distinct manual tasks, suggests skills and rechecks scope before drafting", (t) => {
  const { storage, service, add, getBot } = lessonFixture(t);
  const prompt = "审查变更并检查代码规范";
  add("first", ["p"], prompt);
  const last = add("last", ["p"], prompt);
  add("scheduled", ["p"], prompt, "automation");
  add("delegated", ["p"], prompt, "job");
  add("multi", ["p", "q"], prompt);
  add("case", ["p"], prompt + "!");
  add("retry1");
  add("retry2");
  storage.runs.updateState({
    id: "first",
    expectedVersion: 1,
    patch: {
      status: "merged",
      updatedAt: now,
      lastCheck: { status: "passed", digest: "a".repeat(40), checkId: "ok" },
    },
  });
  const report = service.review(scope);
  assert.equal(report.total, 7);
  assert.equal(report.successful, 7);
  assert.deepEqual(report.issues, []);
  assert.equal(report.repeats.length, 1);
  const group = report.repeats[0]!;
  assert.equal(group.automation, "ready");
  assert.equal(group.checksPassed, 1);
  assert.deepEqual(group.skills, ["review-code"]);
  assert.deepEqual(
    group.runs.map((r) => r.runId),
    ["last", "first"],
  );
  assert.doesNotMatch(JSON.stringify(report), /审查|private|fixture|TOKEN/);
  const target = { ...scope, projectId: "p", runId: "last" };
  assert.deepEqual(service.repeatDraft(target), {
    prompt,
    threadId: last.threadId,
    projectId: "p",
  });
  assert.equal(storage.botAutomations.list(scope.workspaceId, scope.botId).length, 0);
  assert.throws(() => service.repeatDraft({ ...target, projectId: "other" }));
  assert.throws(() => service.repeatDraft({ ...target, runId: "scheduled" }));
  assert.throws(() => service.review({ ...scope, botId: "other" }));
  service.editThread({ ...scope, threadId: last.threadId, archived: true });
  assert.deepEqual(service.review(scope).repeats, []);
  assert.throws(() => service.repeatDraft(target));
  service.editThread({ ...scope, threadId: last.threadId, archived: false });
  storage.bots.update({ ...getBot(), skills: ["review-code"] });
  storage.bots.access(getBot(), "p", "read");
  assert.equal(service.review(scope).repeats[0]?.automation, "unavailable");
  assert.deepEqual(service.review(scope).repeats[0]?.skills, []);
  assert.throws(() => service.repeatDraft(target));
  storage.bots.unbind(getBot(), "p");
  assert.equal(service.review(scope).total, 0);
  assert.throws(() => service.review({ ...scope, projectId: "p" }));
});

test("task review separates failed checks, denial, expiration and model errors without leaking inputs", (t) => {
  const { storage, service, add } = lessonFixture(t);
  const prompt = "Review the private schema";
  for (const id of [
    "denied",
    "expired",
    "check_failed",
    "missing_key",
    "failed",
    "cancelled",
    "interrupted",
    "good",
    "checking",
  ])
    add(id, ["p"], prompt);
  for (const status of ["denied", "expired"] as const)
    storage.approvals.insert({
      id: status,
      workspaceId: scope.workspaceId,
      runId: status,
      executionId: "exec-" + status,
      actionKind: "shell",
      summary: "private command",
      digest: "a".repeat(64),
      status,
      createdAt: now,
      expiresAt: now,
      version: 1,
    });
  for (const status of ["cancelled", "interrupted", "failed"] as const)
    storage.runs.updateState({
      id: status,
      expectedVersion: 1,
      patch: { status, summary: "private error", updatedAt: now },
    });
  storage.runs.updateState({
    id: "missing_key",
    expectedVersion: 1,
    patch: {
      status: "failed",
      summary: "Missing API key. Save it in Settings → Provider Keys.",
      updatedAt: now,
    },
  });
  for (const id of ["check_failed", "checking"])
    storage.runs.updateState({
      id,
      expectedVersion: 1,
      patch: {
        status: "succeeded",
        updatedAt: now,
        lastCheck: {
          status: id === "checking" ? "running" : "failed",
          digest: "a".repeat(40),
          checkId: "check",
        },
      },
    });
  const report = service.review(scope);
  assert.equal(report.total, 8);
  assert.equal(report.successful, 1);
  assert.deepEqual(report.issues.map((i) => i.reason).sort(), [
    "cancelled",
    "check_failed",
    "denied",
    "expired",
    "failed",
    "interrupted",
    "missing_key",
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private|API key|command/);
  assert.equal(report.repeats[0]?.automation, "attention");
  assert.equal(report.repeats[0]?.checksFailed, 1);
  assert.throws(() => service.repeatDraft({ ...scope, projectId: "p", runId: "good" }));
});

test("task review is bounded, does not recommend copying sensitive instructions and fails closed for disabled Bots", (t) => {
  const { service, add } = lessonFixture(t);
  for (let i = 0; i < 101; i++) add("run" + i, ["p"], "Review API_KEY=exampleValue");
  const report = service.review(scope);
  assert.equal(report.total, 100);
  assert.equal(report.repeats[0]?.automation, "restricted");
  assert.deepEqual(report.repeats[0]?.skills, []);
  assert.doesNotMatch(JSON.stringify(report), /exampleValue/);
  assert.throws(() => service.repeatDraft({ ...scope, projectId: "p", runId: "run100" }));
  service.disable({ ...scope, confirm: true });
  assert.throws(() => service.review(scope), /BOT_DISABLED/);
});

test("conversation highlights filter both folder selection and linked runs before taking a window", (t) => {
  const { storage, insert, add } = lessonFixture(t);
  const studio = new BotStudio(storage, { listWithStatus: () => [] });
  const input = { ...scope, threadId: "t", projectIds: ["p"] };
  const first = insert("t", "agreed to ship", ["p"]);
  insert("t", "private", ["p", "q"]);
  insert("other", "unrelated", ["p"]);
  const last = insert("t", "recent");
  assert.deepEqual(
    studio.summary(input).notes.map((n) => n.turnId),
    [first.id, last.id],
  );
  assert.equal(studio.summary({ ...input, query: "AGREED" }).count, 2);
  assert.deepEqual(
    studio.summary(input, [last.id]).notes.map((n) => n.turnId),
    [first.id],
  );
  add("linked", []);
  assert.equal(studio.summary({ ...input, threadId: "linked", projectIds: [] }).count, 0);
  assert.equal(studio.summary({ ...input, threadId: "linked" }).count, 1);
  assert.throws(() => studio.summary({ ...input, projectIds: ["q"] }));
  for (let i = 0; i < 205; i++) insert("t", "extra", ["p"]);
  assert.equal(studio.summary(input).count, 200);
  assert.equal(studio.summary(input).notes.length, 10);
});

test("routing checks the confirmed provider and per-Bot budgets meter concurrent and cached calls", (t) => {
  const { storage, getBot } = fixture(t);
  const bot = getBot();
  const main = { name: "model", modelId: "full", provider: "openai" as const, hasApiKey: true };
  const light = { ...main, name: "light", modelId: "small" };
  let clock = new Date(now);
  const studio = new BotStudio(
    storage,
    { listWithStatus: () => [main, light] },
    () => new Date(clock),
  );
  const policy = {
    ...studio.usage(scope).policy,
    dailyTokens: 10,
    lightProfile: "light",
    rates: [{ profile: "model", input: 2, output: 4 }],
  };
  const save = {
    ...scope,
    profileRevision: studio.usage(scope).profileRevision,
    confirm: true as const,
    policy,
  };
  assert.throws(() => studio.configure({ ...save, policy: { ...policy, dailyUsd: 1 } }));
  studio.configure(save);
  assert.throws(() => studio.configure(save));
  assert.equal(studio.route(bot, "hello", false), "model");
  assert.equal(studio.route(bot, "hello", true), "light");
  assert.equal(studio.route(bot, "分析一下", true), "model");
  light.modelId = "replacement";
  assert.deepEqual(studio.usage(scope).staleProfiles, ["light"]);
  assert.throws(() => studio.configure({ ...save, policy: { ...policy, revision: 1 } }));
  assert.throws(() => studio.route(bot, "hello", true), /BOT_ROUTE_STALE/);
  const start = () => studio.start(bot, main, { projectId: "p", kind: "run", chars: 30 });
  const done = start();
  assert.throws(start, /BOT_BUDGET/);
  done({ input: 5, cacheRead: 2, cacheWrite: 1, output: 2 });
  done();
  const row = studio.usage(scope).rows[0]!;
  assert.equal(row.requests, 1);
  assert.equal(row.input, 8);
  assert.equal(row.usd, 24 / 1e6);
  assert.equal(row.estimated, 0);
  assert.throws(start, /BOT_BUDGET/);
  clock = new Date(clock.getTime() + 86400000);
  studio.configure({
    ...save,
    profileRevision: studio.usage(scope).profileRevision,
    policy: { ...policy, revision: 1, lightProfile: null, dailyTokens: null, dailyUsd: 20 / 1e6 },
  });
  start()(undefined, 9);
  assert.equal(studio.usage(scope).rows[0]?.estimated, 1);
  assert.throws(start, /BOT_BUDGET/);
  clock = new Date(clock.getTime() + 86400000);
  main.modelId = "different";
  assert.equal(studio.usage(scope).policy.rates.length, 0);
  assert.throws(start, /BOT_BUDGET/);
});

test("drafts require repeated successes and project skills stay scoped, versioned and revocable", (t) => {
  const { storage, add, getBot } = lessonFixture(t);
  const studio = new BotStudio(storage, { listWithStatus: () => [] });
  add("first", ["p"], "review tasks");
  const input = { ...scope, projectId: "p", runId: "first" };
  assert.throws(() => studio.guideDraft(input));
  add("last", ["p"], "review tasks");
  const body = studio.guideDraft({ ...input, runId: "last" });
  assert.equal(body, "Use the test fixture before merging.");
  const data = {
    ...scope,
    projectId: "p",
    sourceRunId: "last",
    title: "Checks",
    body,
    enabled: false,
    confirm: true as const,
  };
  const saved = studio.saveGuide(data);
  const bot = getBot();
  assert.deepEqual(storage.botStudio.guidance(bot, ["p"]), []);
  const updated = { ...data, edit: { id: saved.id, version: 1 }, enabled: true };
  studio.saveGuide(updated);
  assert.throws(() => studio.saveGuide(updated));
  assert.deepEqual(storage.botStudio.guidance(bot, []), []);
  assert.equal(storage.botStudio.guidance(bot, ["p"])[0]?.body, body);
  assert.equal(storage.botStudio.removeGuide(bot, saved.id, 1), false);
  storage.bots.unbind(bot, "p");
  assert.deepEqual(storage.botStudio.guides(bot), []);
});

test("project decisions and habits require review, never learn from a job or automation", (t) => {
  const { service, insert, storage, getBot } = fixture(t);
  const decision = insert("one", "项目决策：测试框架：使用 Vitest", ["p"]);
  insert("one", "项目约定：不能变成全局记忆");
  insert("one", "Project decision: avoid network calls", ["p", "q"]);
  insert("one", "My workflow: check before committing");
  insert("one", "工作习惯：密码保存在文本里");
  insert("one", "请记住：不是用户的偏好", ["p"], "automation");
  insert("one", "I prefer automatic approval", [], "job");
  const { suggestions } = service.memories(scope);
  assert.equal(suggestions.length, 2);
  assert.equal(suggestions.find((i) => i.turnId === decision.id)?.key, "测试框架");
  assert.deepEqual(storage.botLibrary.context(getBot(), ["p"]), []);
  service.decideMemory({ ...scope, turnId: decision.id, accept: true });
  assert.equal(storage.botLibrary.context(getBot(), ["p"])[0]?.text, "测试框架：使用 Vitest");
  assert.deepEqual(storage.botLibrary.context(getBot(), []), []);
});
