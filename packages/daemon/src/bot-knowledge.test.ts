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
  storage.insertWorkspace({ ...dates, id: bot.workspaceId, name: "Workspace" });
  storage.bots.insert(bot);
  storage.insertProject({ ...dates, id: "p", workspaceId: "w", name: "App", rootPath, kind });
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
  assert.equal(storage.botKnowledge.candidates("p", "original", 3).length, 0);
  fs.unlinkSync(path.join(rootPath, "app.ts"));
  await service.tick(now + interval * 3);
  assert.equal(index().files, 1);
  assert.equal(storage.botKnowledge.candidates("p", "changed", 3).length, 0);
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
  assert.equal(storage.botKnowledge.candidates("p", "replaced", 3).length, 0);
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
