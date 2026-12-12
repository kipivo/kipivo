import test from "node:test";
import assert from "node:assert/strict";
import { quickEntries, quickShortcut } from "../src/lib/bot-quick-access.ts";

test("quick access matches multiple keywords without confusing similarly named Bots", () => {
  const base = { workspaceId: "ws", botId: "a", botName: "助手" };
  const data = {
    chats: [
      { ...base, modelProfile: "Main", folders: ["App", "UI"] },
      { ...base, botId: "b", workspaceId: "second", modelProfile: "Main", folders: [] },
    ],
    runs: [
      {
        ...base,
        runId: "run_42",
        projectName: "UI",
        projectId: "p",
        status: "running",
        expiresAt: null,
      },
    ],
  };
  const keys = (query) => quickEntries(data, query).map((entry) => entry.key);
  assert.deepEqual(keys(""), ["run:run_42", "chat:a", "chat:b"]);
  assert.deepEqual(keys("  助手   UI "), ["run:run_42", "chat:a"]);
  assert.deepEqual(keys("main app"), ["chat:a"]);
  assert.deepEqual(keys("RUN_42"), ["run:run_42"]);
  assert.deepEqual(keys("missing"), []);
});

test("quick access never intercepts composition, repeated or modified shortcuts", () => {
  assert.ok(quickShortcut({ metaKey: true, key: "K" }));
  assert.ok(quickShortcut({ ctrlKey: true, key: "k" }));
  for (const extra of [
    { isComposing: true },
    { repeat: true },
    { shiftKey: true },
    { altKey: true },
    { defaultPrevented: true },
    { ctrlKey: false },
    { key: "x" },
  ])
    assert.equal(quickShortcut({ ctrlKey: true, key: "k", ...extra }), false);
});
