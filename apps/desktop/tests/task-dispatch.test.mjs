import { test } from "node:test";
import assert from "node:assert/strict";
import { removeServer } from "../src/lib/mcp-server.ts";
import { createTaskDispatcher } from "../src/lib/task-dispatch.ts";
const target = { workspaceId: "w", projectId: "p", prompt: "fixture", modelSelectionMode: "auto" };
test("ambiguous delivery replays the same ID and retries only the unfinished stage", async () => {
  const sent = [];
  const submit = createTaskDispatcher({
    async sendCommand(c) {
      sent.push(c);
      if (sent.length === 1 || sent.length === 3) throw Error("offline");
      return { ok: true, data: { taskId: "task", runId: "run" } };
    },
  });
  await assert.rejects(submit(target));
  await assert.rejects(submit(target));
  await submit(target);
  await submit(target);
  assert.deepEqual(
    sent.map((s) => s.body.type),
    ["task.create", "task.create", "run.start", "run.start", "task.create", "run.start"],
  );
  assert.equal(sent[0].commandId, sent[1].commandId);
  assert.equal(sent[2].commandId, sent[3].commandId);
  assert.notEqual(sent[0].commandId, sent[4].commandId);
});
test("rejected run reuses task, changed workspace never reuses task", async () => {
  const sent = [];
  const submit = createTaskDispatcher({
    async sendCommand(c) {
      sent.push(c);
      return c.body.type === "task.create" ? { ok: true, data: { taskId: "t" } } : { ok: false };
    },
  });
  await submit(target);
  await submit(target);
  await submit({ ...target, workspaceId: "other" });
  assert.equal(sent[2].body.taskId, "t");
  assert.notEqual(sent[1].commandId, sent[2].commandId);
  assert.equal(sent[3].body.type, "task.create");
});
test("MCP removal distinguishes absence and rejection", async () => {
  let calls = 0;
  const reload = async () => {
    calls++;
  };
  await assert.rejects(
    removeServer(async () => {
      throw Error("failed");
    }, reload),
  );
  assert.equal(await removeServer(async () => ({ removed: false }), reload), false);
  assert.equal(await removeServer(async () => ({ removed: true }), reload), true);
  assert.equal(calls, 2);
});
