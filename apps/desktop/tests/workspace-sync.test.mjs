import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceSync } from "../src/lib/workspace-sync.ts";

function fixture(t, read) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const log = [];
  const sync = createWorkspaceSync({
    cursor: () => 0,
    read: async (id, keys) => {
      log.push(["read", ...keys]);
      return read ? read(id) : "data";
    },
    apply: (id, patch) => log.push(["apply", id, patch]),
    commit: (id, seq) => log.push(["commit", id, seq]),
    onFailure: () => log.push(["failure"]),
  });
  t.after(sync.reset);
  sync.select("a");
  const event = (seq, entityType = "run", workspaceId = "a") =>
    sync.receive({ workspaceId, entityType, workspaceSeq: seq });
  async function tick(ms = 60) {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { sync, log, event, tick };
}
test("project registration and bursts invalidate only the affected lists", async (t) => {
  const { event, log, tick } = fixture(t);
  event(1, "project");
  await tick();
  assert.deepEqual(log, [
    ["read", "projects"],
    ["apply", "a", "data"],
    ["commit", "a", 1],
  ]);
  log.length = 0;
  for (let seq = 2; seq <= 11; seq++) event(seq);
  assert.equal(event(11), false);
  assert.equal(event(12, "project", "b"), false);
  await tick();
  assert.deepEqual(log, [
    ["read", "runs"],
    ["apply", "a", "data"],
    ["commit", "a", 11],
  ]);
});
test("a gap and a reconnect refresh all projections even without more events", async (t) => {
  const { event, sync, log, tick } = fixture(t);
  event(4);
  await tick();
  assert.equal(log[0].length, 7);
  sync.ready("a", 4, true);
  await tick();
  assert.equal(log[3].length, 7);
  assert.equal(log.filter((x) => x[0] === "commit").length, 1);
});
test("late reads cannot publish across A to B to A", async (t) => {
  const wait = Promise.withResolvers();
  const { sync, event, log, tick } = fixture(t, () => wait.promise);
  event(1);
  await tick();
  sync.select("b");
  sync.select("a");
  wait.resolve("old");
  await tick();
  assert.deepEqual(log, [["read", "runs"]]);
});
test("a failure retains invalidations until successful retry", async (t) => {
  let attempts = 0;
  const { event, log, tick } = fixture(t, () => {
    if (!attempts++) throw Error("offline");
    return "ok";
  });
  event(1);
  await tick();
  assert.deepEqual(log, [["read", "runs"], ["failure"]]);
  await tick(2000);
  assert.deepEqual(log.slice(-3), [
    ["read", "runs"],
    ["apply", "a", "ok"],
    ["commit", "a", 1],
  ]);
});
test("events arriving during a read form a separate batch with their own cursor", async (t) => {
  const wait = Promise.withResolvers();
  const { event, log, tick } = fixture(t, () => wait.promise);
  event(1);
  await tick();
  event(2, "project");
  await tick();
  assert.equal(log.length, 1);
  wait.resolve("ok");
  await tick();
  assert.deepEqual(log.at(-1), ["commit", "a", 1]);
  await tick();
  assert.deepEqual(log.slice(-3), [
    ["read", "projects"],
    ["apply", "a", "ok"],
    ["commit", "a", 2],
  ]);
});
