import assert from "node:assert/strict";
import test from "node:test";
import { createReplyProgress } from "../src/lib/bot-reply-progress.ts";

const request = { workspaceId: "workspace", botId: "bot", requestId: "request" };

test("the first text is delivered without a timer and slow hints reset on new content", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const progress = createReplyProgress();
  const reads = [];
  const stop = progress.watch(request, (scope) => {
    const next = Promise.withResolvers();
    reads.push({ scope, next });
    return next.promise;
  });
  assert.deepEqual(reads[0].scope, { ...request, afterLength: 0 });
  t.mock.timers.tick(8000);
  assert.equal(progress.store.getState().slow, true);
  reads[0].next.resolve("首");
  await Promise.resolve();
  assert.deepEqual(progress.store.getState(), { partial: "首", slow: false });
  t.mock.timers.tick(60);
  assert.equal(reads[1].scope.afterLength, 1);
  t.mock.timers.tick(7940);
  assert.equal(progress.store.getState().slow, true);
  reads[1].next.resolve("首段");
  await Promise.resolve();
  assert.deepEqual(progress.store.getState(), { partial: "首段", slow: false });
  t.mock.timers.tick(60);
  stop();
  reads[2].next.resolve("late");
  await Promise.resolve();
  t.mock.timers.tick(10000);
  assert.equal(reads.length, 3);
  assert.deepEqual(progress.store.getState(), { partial: "首段", slow: false });
});

test("startup races and preview failures recover without changing the request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const progress = createReplyProgress();
  let calls = 0;
  const stop = progress.watch(request, async (input) => {
    assert.deepEqual(input, { ...request, afterLength: 0 });
    if (++calls === 1) return null;
    if (calls === 2) throw Error("read interrupted");
    return "ready";
  });
  await Promise.resolve();
  t.mock.timers.tick(40);
  await Promise.resolve();
  t.mock.timers.tick(600);
  await Promise.resolve();
  assert.equal(progress.store.getState().partial, "ready");
  stop();
});
