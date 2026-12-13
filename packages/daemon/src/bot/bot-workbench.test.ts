import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LocalFsStorage, SqliteStorage } from "@kipivo/storage";
import type { Bot } from "@kipivo/protocol/domain";
import { createBotFolders } from "./bot-folders.js";
import { BotWorkbenchService } from "./bot-workbench.js";

test("workbench results are run-scoped, digest-bound and withdrawn when the folder is revoked", async (t) => {
  const storage = new SqliteStorage({ dbPath: ":memory:" });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-results-")));
  t.after(() => {
    storage.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const fsStorage = new LocalFsStorage(path.join(root, "state"));
  const repo = path.join(root, "repo"),
    worktree = path.join(root, "worktree");
  fs.mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Tester", "-c", "user.email=test@example.test", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  git("init", "-b", "main");
  fs.writeFileSync(path.join(repo, "README.md"), "same");
  git("add", "README.md");
  git("commit", "-m", "initial");
  git("worktree", "add", "--detach", worktree, "HEAD");
  const baseSha = git("rev-parse", "HEAD");
  fs.writeFileSync(path.join(worktree, "note.md"), "output");
  fs.symlinkSync(path.join(repo, "README.md"), path.join(worktree, "link"));
  const now = new Date().toISOString();
  const meta = { createdAt: now, updatedAt: now, version: 1 };
  const scope = { workspaceId: "w", botId: "b", runId: "r" };
  const bot: Bot = {
    id: "b",
    workspaceId: "w",
    name: "Bot",
    avatar: "B",
    createdAt: now,
    memory: "private",
    instructions: "system prompt",
    skills: [],
    modelProfile: "test",
    environment: "local",
    folders: [],
  };
  storage.workspaces.insert({ ...meta, id: "w", name: "Private" });
  storage.bots.insert(bot);
  storage.projects.insert({
    ...meta,
    id: "p",
    workspaceId: "w",
    kind: "git",
    name: "Repo",
    rootPath: repo,
  });
  storage.bots.bind(bot, "p", "write");
  storage.tasks.insert({
    ...meta,
    id: "t",
    workspaceId: "w",
    projectId: "p",
    prompt: "private prompt",
  });
  storage.runs.insert({
    ...meta,
    id: "r",
    workspaceId: "w",
    projectId: "p",
    taskId: "t",
    executionId: "e",
    status: "succeeded",
    summary: "Summary",
    baseSha,
    worktreePath: worktree,
    parentRunId: null,
    forkFromCheckpointId: null,
    executorMode: "api",
  });
  for (const id of ["new", "old"])
    storage.approvals.insert({
      id,
      workspaceId: "w",
      runId: "r",
      executionId: "e",
      summary: "Action",
      digest: "0".repeat(64),
      status: "pending",
      actionKind: "shell.exec",
      version: 1,
      createdAt: now,
      expiresAt: new Date(Date.now() + (id === "new" ? 1 : -1) * 60000).toISOString(),
    });
  const blob = fsStorage.storeArtifactBytes(Buffer.from("report"));
  storage.artifacts.insert({
    id: "a",
    workspaceId: "w",
    runId: "r",
    sha256: blob.sha256,
    byteSize: blob.byteSize,
    mimeType: "text/plain",
    createdAt: now,
  });
  const api = new BotWorkbenchService({
    storage,
    fsStorage,
    folders: createBotFolders(fsStorage.rootDir),
    botService: { ask: async () => assert.fail() },
    profiles: () => [],
    active: () => true,
  });
  assert.doesNotMatch(JSON.stringify(api.choices()), /private|system prompt/);
  const snapshot = api.snapshot();
  assert.equal(snapshot.bots[0]?.folders[0]?.valid, true);
  assert.equal(snapshot.bots[0]?.folders[0]?.revision, undefined);
  const watched = (await api.watchedSnapshot()).bots[0]?.folders[0];
  assert.equal(watched?.revision, baseSha);
  assert.equal(watched?.source, "git");
  assert.doesNotMatch(JSON.stringify(watched), /rootPath|prompt/);
  assert.deepEqual(
    snapshot.events.map((e) => e.id),
    ["new", "r"],
  );
  assert.doesNotMatch(JSON.stringify(snapshot), /prompt/);
  await assert.rejects(api.result({ ...scope, workspaceId: "other" }));
  const detail = await api.result(scope);
  assert.equal(detail.recovery.guarded, false);
  assert.equal(detail.recovery.approvals, 0);
  assert.equal(detail.recovery.threadId, undefined);
  assert.doesNotMatch(JSON.stringify(detail.recovery), /prompt|rootPath/);
  assert.match(detail.diff!, /\+output/);
  assert.deepEqual(
    detail.files.map((f) => f.name),
    ["a", "note.md"],
  );
  const file = detail.files[1]!,
    artifact = detail.files[0]!;
  const read = async (f: typeof file) =>
    Buffer.from((await api.read({ ...scope, ...f })).base64, "base64").toString();
  assert.equal(await read(file), "output");
  assert.equal(await read(artifact), "report");
  await assert.rejects(read({ ...file, id: baseSha }));
  fs.writeFileSync(blob.objectPath, "tamper");
  await assert.rejects(read(artifact));
  fs.writeFileSync(path.join(worktree, "note.md"), "changed");
  await assert.rejects(read(file));
  fs.renameSync(worktree, worktree + "-renamed");
  fs.symlinkSync(repo, worktree, "junction");
  assert.equal((await api.result(scope)).diff, null);
  await assert.rejects(read(file));
  storage.bots.unbind(bot, "p");
  assert.deepEqual(api.snapshot().events, []);
  await assert.rejects(api.result(scope));
  storage.botLibrary.setDisabled(bot, true);
  assert.deepEqual(api.choices(), []);
});
