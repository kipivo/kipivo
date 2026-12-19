import assert from "node:assert/strict";
import test from "node:test";
import { conversation, emptyChat } from "./agent.ts";

test("a chat allows only one active turn and preserves ordered replies", () => {
  const sent = conversation(emptyChat, { type: "send", prompt: "  Explain this.  " });
  assert.equal(conversation(sent, { type: "send", prompt: "Again" }), sent);
  assert.equal(conversation(sent, { type: "reset" }), sent);
  const reading = conversation(sent, { type: "working" });
  assert.equal(reading.phase, "working");
  const reply = conversation(reading, { type: "message", text: "First" });
  const done = conversation(reply, { type: "done" });
  assert.deepEqual(done.messages, [
    { role: "user", text: "Explain this." },
    { role: "assistant", text: "First" },
  ]);
  assert.equal(conversation(done, { type: "reset" }), emptyChat);
});

test("a late event cannot append to a stopped or empty chat", () => {
  assert.equal(conversation(emptyChat, { type: "send", prompt: "  " }), emptyChat);
  const sent = conversation(emptyChat, { type: "send", prompt: "Hello" });
  const stopping = conversation(sent, { type: "stop" });
  const late = { type: "message", text: "Too late" } as const;
  assert.equal(conversation(stopping, late), stopping);
  const stopped = conversation(stopping, { type: "failed", reason: "Stopped." });
  assert.equal(stopped.phase, "idle");
  assert.equal(stopped.error, "Stopped.");
  assert.equal(conversation(emptyChat, late), emptyChat);
  assert.equal(conversation(stopped, { type: "send", prompt: "Retry" }).error, null);
});
