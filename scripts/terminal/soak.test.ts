import assert from "node:assert/strict";
import { test } from "vitest";
import { matchesHistory, parseTurns } from "./soak.js";

test("long terminal runs are opt-in and bounded before compiling", () => {
  assert.equal(parseTurns(undefined), 0);
  assert.equal(parseTurns("40"), 40);
  assert.equal(parseTurns("10000"), 10000);
  for (const input of ["", "-1", "0", "39", "40.1", "1e3", "10001", "x"]) {
    assert.throws(() => parseTurns(input), /--turns/);
  }
});

test("history validation catches partial answers, failed turns, replays and stale context", () => {
  const system = { role: "system", content: "test" };
  const prompt = { role: "user", content: "turn-16" };
  const first = { role: "user", content: "turn-12" };
  const reply = { role: "assistant", content: "answer-12:" + "x".repeat(32 * 1024) };
  const valid = [system, first, reply, prompt];
  assert.ok(matchesHistory(valid, 16, [12]));
  assert.ok(!matchesHistory(valid, 16, [13]));
  assert.ok(!matchesHistory(valid, 17, [12]));
  assert.ok(!matchesHistory(valid, 16, []));
  assert.ok(!matchesHistory([system, reply, first, prompt], 16, [12]));
  assert.ok(
    !matchesHistory(
      [system, first, { ...reply, content: reply.content.slice(0, -1) }, prompt],
      16,
      [12],
    ),
  );
  assert.ok(matchesHistory([system, prompt], 16, []));
});
