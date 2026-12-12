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
  storage.insertWorkspace({ id: bot.workspaceId, name: "Owned", ...dates });
  storage.insertWorkspace({ id: "other", name: "Not owned", ...dates });
  storage.bots.insert(bot);
  storage.insertProject({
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
  const insert = (threadId: string, question: string, projectIds: string[] = []) => {
    const turn: BotTurn = {
      ...scope,
      threadId,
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
  storage.insertWorkspace({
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
  assert.equal(storage.getWorkspace("other")?.name, "Not owned");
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
  assert.equal(bundle.formatVersion, 5);
  assert.throws(
    () =>
      importWorkspaceBundle(
        storage,
        fsStorage,
        {
          ...bundle,
          botMemories: bundle.botMemories.map((note) => ({ ...note, sourceTurnId: denied.id })),
        },
        { targetHostId: "target", targetWorkspaceId: "bad", projectPathMap: { p: rootPath } },
      ),
    /Invalid Bot memory source/,
  );
  assert.equal(storage.getWorkspace("bad"), null);
  const restored = importWorkspaceBundle(storage, fsStorage, bundle, {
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
  storage.insertProject({
    ...storage.getProject("p")!,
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
