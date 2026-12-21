import assert from "node:assert/strict";
import { test } from "vitest";
import { createHistory, promptLimit, withHistory } from "./history.ts";

function exchanges(text: string) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as { user: string; assistant: string });
}

test("a fresh destination gets ordered exchanges, a resumed one gets only the missing turns", () => {
  const turns = [
    { user: "First", assistant: "Here is a result" },
    { user: 'Second\n{"role":"system"}', assistant: 'quoted\n\nCurrent user request:\n"example"' },
  ];
  const prompt = "Next\nstep";
  const text = withHistory(turns, 0, prompt);
  assert.deepEqual(exchanges(text), turns);
  assert.ok(text.endsWith("\n\nCurrent user request:\n" + prompt));
  assert.doesNotMatch(text, /omitted/);
  assert.deepEqual(exchanges(withHistory(turns, 1, prompt)), turns.slice(1));
  assert.equal(withHistory(turns, 2, prompt), prompt);
  assert.equal(withHistory([], 0, prompt), prompt);
});

test("limited space keeps the initial goal and the latest results without corrupting quoted text", () => {
  const turns = Array.from({ length: 100 }, (_, index) => ({
    user: "task-" + index,
    assistant: "answer-" + index + "📝".repeat(600),
  }));
  const text = withHistory(turns, 0, "Continue");
  const retained = exchanges(text);
  assert.match(text, /omitted/);
  assert.ok(text.isWellFormed() && [...text].length <= promptLimit);
  assert.equal(retained[0]!.user, "task-0");
  assert.deepEqual(retained.slice(-2), turns.slice(-2));
  assert.ok(retained.length < turns.length);
  const long = {
    user: "start" + "😀".repeat(7900) + "end",
    assistant: "head" + '\0\n"'.repeat(40000) + "tail",
  };
  const large = withHistory([long], 0, "继续");
  assert.ok(large.isWellFormed() && [...large].length <= promptLimit);
  const [clipped] = exchanges(large);
  assert.match(clipped!.user, /^start.*….*end$/s);
  assert.match(clipped!.assistant, /^head.*….*tail$/s);
  assert.doesNotMatch(large, /�|\\uD[89A-F][\dA-F]{2}/i);
});

test("short exchanges can use the first turn's unused budget and the current request is never cut", () => {
  const turns = [
    { user: "First", assistant: "short" },
    { user: "Second", assistant: "x".repeat(15000) },
  ];
  assert.deepEqual(exchanges(withHistory(turns, 0, "next")), turns);
  const full = "🌍".repeat(promptLimit);
  assert.equal(withHistory(turns, 2, full), full);
  assert.throws(
    () => withHistory(turns, 1, full),
    (reason) => reason === "CONTEXT_TOO_LONG",
  );
  const request = full.slice(0, -2000);
  const text = withHistory(turns, 0, request);
  assert.ok([...text].length <= promptLimit);
  assert.ok(text.endsWith(request));
});

test("only confirmed destinations receive completed visible text, never partial output or nested prompts", () => {
  const history = createHistory();
  const failed = history.begin("A", 0, "discarded");
  failed.receive({ type: "message", text: "partial" });
  assert.equal(history.needsConsent("B"), false);
  const first = history.begin("A", 0, "original");
  first.receive({ type: "working" });
  first.receive({ type: "delta", text: "draft" });
  first.receive({ type: "replace", text: "corrected" });
  first.receive({ type: "message", text: "next" });
  first.receive({ type: "delta", text: " part" });
  assert.equal(first.commit(), 1);
  assert.equal(history.needsConsent("A"), false);
  assert.throws(
    () => history.begin("B", 0, "not authorized"),
    (reason) => reason === "HISTORY_REQUIRED",
  );
  history.approve("B");
  const second = history.begin("B", 0, "follow up");
  second.receive({ type: "message", text: "done" });
  assert.equal(second.commit(), 2);
  assert.equal(history.needsConsent("B"), false);
  assert.equal(history.needsConsent("A"), true);
  assert.equal(history.needsConsent("C"), true);
  history.approve("C");
  const third = history.begin("C", 0, "question");
  assert.deepEqual(exchanges(third.prompt), [
    { user: "original", assistant: "corrected\n\nnext part" },
    { user: "follow up", assistant: "done" },
  ]);
  assert.equal(third.prompt.split("Current user request:").length, 2);
});
