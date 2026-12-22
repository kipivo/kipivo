import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localModels, profileDirectory } from "@kipivo/agent/local";
import { listen, localRequest, prepareDirectory } from "@kipivo/link";
import type { Action, Submission } from "@kipivo/protocol/tasks";
import { onTestFinished, test, vi } from "vitest";
import { startService, stopOrphan } from "./index.ts";
import { openStore } from "./store.ts";

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "kp-"));
  onTestFinished(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const root = profileDirectory("dev");
  assert.equal(root, join(home, ".kipivo-dev"));
  const project = join(await realpath(home), "project");
  await mkdir(project);
  const [connection] = await localModels("dev", {
    type: "save",
    name: "Local",
    model: "sample",
    contextWindow: 32768,
    apiKey: "",
    baseUrl: "http://127.0.0.1:1/v1",
  });
  assert.ok(connection);
  const input: Submission = {
    type: "submit",
    id: randomUUID(),
    provider: connection.id,
    title: "Example",
    goal: "Synthetic input",
    project,
    dueAt: Date.now() + 900000,
  };
  const request = (action: Action, owner = "guest") =>
    localRequest(root, { action, owner }, () => assert.fail("Unexpected launch"));
  return { root, input, request };
}

test("an exclusive lock prevents concurrent owners from recovering the same work", async () => {
  const { root } = await fixture();
  const directory = await prepareDirectory(root);
  const first = openStore(directory);
  try {
    assert.throws(() => openStore(directory));
    if (process.geteuid) {
      const info = await lstat(join(directory, "queue.sqlite"));
      assert.equal(info.mode & 0o777, 0o600);
    }
  } finally {
    first.close();
  }
  const second = openStore(directory);
  second.close();
});

test("orphan cleanup respects exclusive ownership and other workspaces' pending jobs", async () => {
  const { root, input, request } = await fixture();
  const service = await startService("dev");
  try {
    await assert.rejects(stopOrphan("dev", "guest"));
    assert.deepEqual(await request(input, "b".repeat(64)), { type: "ok" });
  } finally {
    await service.stop();
  }
  const close = await listen(root, async () => ({ type: "ok" }));
  await close(false);
  assert.deepEqual(await stopOrphan("dev", "guest"), { type: "error", reason: "busy" });
  assert.ok((await lstat(join(root, "tasks-v1", "endpoint"))).isFile());
});

test("a restart restores scoped scheduled jobs, excludes retired data and replaces the cursor", async () => {
  const { root, input, request } = await fixture();
  const account = "a".repeat(64);
  const id = input.id;
  const first = await startService("dev");
  let cursor: string;
  try {
    assert.deepEqual(await request(input), { type: "ok" });
    assert.deepEqual(await request({ ...input, title: "Account" }, account), { type: "ok" });
    const result = await request({ type: "sync", cursor: null });
    assert.ok(result.type === "snapshot");
    cursor = result.cursor;
    assert.deepEqual(
      result.tasks.map((t) => t.title),
      ["Example"],
    );
    assert.deepEqual(await request({ type: "stop" }), { type: "error", reason: "busy" });
    assert.deepEqual(await request({ type: "cancel", id, attempt: 1 }), { type: "ok" });
    assert.deepEqual(await request({ type: "remove", id, attempt: 1 }), { type: "ok" });
  } finally {
    await first.stop();
  }
  assert.deepEqual(await request({ type: "sync", cursor: null }), { type: "offline" });
  const second = await startService("dev");
  try {
    const current = await request({ type: "sync", cursor });
    assert.ok(current.type === "snapshot");
    assert.notEqual(current.cursor, cursor);
    assert.deepEqual(current.tasks, []);
    assert.deepEqual(await request(input), { type: "error", reason: "conflict" });
    const detail = await request({ type: "get", id }, account);
    assert.ok(detail.type === "detail");
    assert.equal(detail.task.status, "queued");
    assert.equal(detail.task.title, "Account");
    assert.equal(detail.goal, input.goal);
    assert.equal(detail.task.dueAt, input.dueAt);
    assert.ok(!JSON.stringify(detail).includes(root));
    assert.ok(!JSON.stringify(detail).includes(input.provider));
  } finally {
    await second.stop();
  }
});

test.each(["project", "model"] as const)(
  "the service revalidates the saved %s before dispatch",
  async (kind) => {
    const { root, input, request } = await fixture();
    const service = await startService("dev");
    try {
      assert.deepEqual(await request(input), { type: "ok" });
    } finally {
      await service.stop();
    }
    if (kind === "project") {
      await rename(input.project, input.project + "-original");
      await mkdir(input.project);
    } else {
      await localModels("dev", { type: "remove", id: input.provider });
    }
    const store = openStore(await prepareDirectory(root));
    try {
      const job = store.pending()[0];
      assert.ok(job);
      store.save({ ...job, task: { ...job.task, dueAt: Date.now() - 1000 } });
    } finally {
      store.close();
    }
    const next = await startService("dev");
    try {
      await vi.waitFor(async () => {
        const result = await request({ type: "get", id: input.id });
        assert.ok(result.type === "detail");
        assert.equal(result.task.status, "failed");
        assert.equal(result.task.error, kind);
        assert.equal(result.answer, null);
      });
    } finally {
      await next.stop();
    }
  },
);
