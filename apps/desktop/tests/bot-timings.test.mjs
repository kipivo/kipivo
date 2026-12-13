import test from "node:test";
import assert from "node:assert/strict";
import { replySamples, startReplyTimer, summarizeReplies } from "../src/lib/bot-timings.ts";

test("desktop latency is scoped, bounded and counts failed retries separately from final replies", (t) => {
  const data = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => data.get(key),
      setItem: (key, value) => data.set(key, value),
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else delete globalThis.localStorage;
  });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const run = () => startReplyTimer("one", "bot", "req", "main", "fast");
  run().failure(Error("BOT_MODEL_BUSY"));
  run().failure(Error("BOT_CHAT_STOPPED"));
  const timer = run();
  now = 150;
  timer.onFirst();
  now = 200;
  timer.onFirst();
  now = 350;
  timer.success("fast");
  run().success("fast");
  const rows = replySamples("one", "bot");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].firstMs, 150);
  assert.equal(rows[1].totalMs, 350);
  assert.ok(rows[1].switched);
  assert.deepEqual(replySamples("two", "bot"), []);
  assert.deepEqual(replySamples("one", "other"), []);
  const next = startReplyTimer("one", "bot", "req-2", "fast");
  now += 50;
  next.success("fast");
  const stats = summarizeReplies(replySamples("one", "bot"));
  assert.equal(stats[0].failures, 1);
  assert.equal(stats[0].first, undefined);
  assert.deepEqual(stats[1], { model: "fast", count: 2, failures: 0, first: 100, total: 200 });
  for (let i = 0; i < 104; i++) startReplyTimer("one", "bot", String(i), "main").success();
  assert.equal(replySamples("one", "bot").length, 100);
  assert.equal(replySamples("one", "bot")[0].requestId, "4");
  data.set([...data.keys()][0], "broken");
  assert.deepEqual(replySamples("one", "bot"), []);
});
