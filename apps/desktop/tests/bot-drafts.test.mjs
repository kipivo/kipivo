import test from "node:test";
import assert from "node:assert/strict";
import { botSelectionKey, forgetBotPreferences } from "../src/lib/bot-drafts.ts";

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
