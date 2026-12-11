import assert from "node:assert/strict";
import test from "node:test";
import { FakeClock, FakeIdGenerator } from "./index.js";

test("FakeClock advances deterministically", () => {
  const clock = new FakeClock("2026-12-11T08:00:00.000Z");
  assert.equal(clock.nowIso(), "2026-12-11T08:00:00.000Z");
  clock.advanceMs(5_000);
  assert.equal(clock.nowIso(), "2026-12-11T08:00:05.000Z");
});

test("FakeIdGenerator generates monotonic scoped IDs", () => {
  const ids = new FakeIdGenerator();
  assert.equal(ids.next("run"), "run_0001");
  assert.equal(ids.next("run"), "run_0002");
  assert.equal(ids.next("pty"), "pty_0001");
});
