import test from "node:test";
import assert from "node:assert/strict";
import {
  botSelectionKey,
  forgetBotPreferences,
  saveChatDraft,
  saveFloatingThread,
} from "../src/lib/bot-drafts.ts";

test("deleting a Bot removes only its own locally cached drafts and selection", () => {
  const a = botSelectionKey("alice"),
    b = botSelectionKey("alice.other");
  const map = new Map([
    [a, "bot"],
    [a + ".bot", "thread"],
    [a + ".bot.thread.draft", "text"],
    [a + ".bot..draft", "new"],
    [b + ".bot.thread.draft", "other"],
    [a + ".bot2.thread.draft", "second"],
  ]);
  const store = {
    getItem: (key) => map.get(key),
    removeItem: (key) => map.delete(key),
    key: (index) => [...map.keys()][index],
    get length() {
      return map.size;
    },
  };
  forgetBotPreferences(store, a, "bot");
  assert.deepEqual([...map.values()], ["other", "second"]);
});

test("floating chat remembers the selected profile per account and preserves a reviewed folder scope", () => {
  const values = new Map();
  const store = {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k),
  };
  const key = botSelectionKey("a") + ".bot.thread";
  saveFloatingThread(store, "a", "bot", "thread", "revision");
  assert.equal(values.get(key + ".folders"), "[]");
  assert.equal(values.get(key + ".model"), "revision");
  values.set(key + ".folders", '["project"]');
  saveFloatingThread(store, "b", "bot", "thread", "other");
  saveFloatingThread(store, "a", "bot", "thread", "");
  assert.equal(values.get(key + ".folders"), '["project"]');
  assert.equal(values.has(key + ".model"), false);
  assert.equal(values.get(botSelectionKey("b") + ".bot.thread.model"), "other");
});

test("an unsent first draft remembers its model until cleared and never seeds another new conversation", () => {
  const values = new Map();
  const store = { setItem: (k, v) => values.set(k, v), removeItem: (k) => values.delete(k) };
  const key = botSelectionKey("a") + ".bot.";
  saveChatDraft(store, key, undefined, "draft", "revision");
  assert.equal(values.get(key + ".model"), "revision");
  assert.equal(values.get(key + ".draft"), "draft");
  saveChatDraft(store, key, undefined, "draft", "auto");
  assert.equal(values.get(key + ".model"), "auto");
  saveChatDraft(store, key, undefined, "", "auto");
  assert.equal(values.size, 0);
  saveChatDraft(store, key + "thread", "thread", "", "revision");
  assert.equal(values.get(key + "thread.model"), "revision");
  assert.equal(values.has(key + ".model"), false);
});

test("a floating reply never redirects an unsent main-window draft", () => {
  const values = new Map();
  const store = {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k),
  };
  const key = botSelectionKey("a") + ".bot.thread";
  for (const model of ["revision", "auto", ""]) {
    saveChatDraft(store, key, "thread", "unsent", model);
    saveFloatingThread(store, "a", "bot", "thread", "other");
    assert.equal(values.get(key + ".model"), model || undefined);
    assert.equal(values.get(key + ".draft"), "unsent");
    assert.equal(values.has(key + ".folders"), false);
  }
  saveChatDraft(store, key, "thread", "", "");
  saveFloatingThread(store, "a", "bot", "thread", "other");
  assert.equal(values.get(key + ".model"), "other");
});
