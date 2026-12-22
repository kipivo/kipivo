import assert from "node:assert/strict";
import { test } from "vitest";
import { conversation, emptyChat } from "./agent.js";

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
  const pending = conversation(stopping, late);
  assert.deepEqual(pending.messages, sent.messages);
  const stopped = conversation(pending, { type: "failed", reason: "STOPPED" });
  assert.equal(stopped.phase, "idle");
  assert.equal(stopped.error, "STOPPED");
  assert.deepEqual(stopped.messages, sent.messages);
  assert.equal(stopped.pending, undefined);
  assert.equal(conversation(stopped, late), stopped);
  assert.equal(conversation(emptyChat, late), emptyChat);
  assert.equal(conversation(stopped, { type: "send", prompt: "Retry" }).error, null);
});

test("a completed turn keeps channel messages received after a stop request", () => {
  const sent = conversation(emptyChat, { type: "send", prompt: "Hello" });
  const stopping = conversation(sent, { type: "stop" });
  const first = conversation(stopping, { type: "message", text: "One" });
  const last = conversation(first, { type: "message", text: "Two" });
  assert.deepEqual(last.messages, sent.messages);
  const completed = conversation(last, { type: "done" });
  assert.equal(completed.phase, "idle");
  assert.equal(completed.error, null);
  assert.equal(completed.pending, undefined);
  assert.deepEqual(
    completed.messages.map(({ text }) => text),
    ["Hello", "One", "Two"],
  );
  assert.equal(conversation(completed, { type: "resume" }), completed);
  assert.equal(conversation(completed, { type: "failed", reason: "STOPPED" }), completed);
});

test("a rejected stop resumes delivery and allows another attempt", () => {
  const sent = conversation(emptyChat, { type: "send", prompt: "Hello" });
  const stopping = conversation(sent, { type: "stop" });
  const pending = conversation(stopping, { type: "message", text: "Before retry" });
  const resumed = conversation(pending, { type: "resume" });
  assert.equal(resumed.phase, "waiting");
  assert.equal(resumed.pending, undefined);
  const retry = conversation(resumed, { type: "stop" });
  const late = conversation(retry, { type: "message", text: "After retry" });
  const stopped = conversation(late, { type: "failed", reason: "STOPPED" });
  assert.deepEqual(
    stopped.messages.map(({ text }) => text),
    ["Hello", "Before retry"],
  );
});

test("ACP chunks preserve whitespace and commit late text only when cancellation loses", () => {
  const sent = conversation(emptyChat, { type: "send", prompt: "Test" });
  const first = conversation(sent, { type: "delta", text: "Hello" });
  const space = conversation(first, { type: "delta", text: " " });
  const stop = conversation(space, { type: "stop" });
  const last = conversation(stop, { type: "delta", text: "world" });
  assert.deepEqual(last.messages, space.messages);
  assert.deepEqual(conversation(last, { type: "done" }).messages, [
    { role: "user", text: "Test" },
    { role: "assistant", text: "Hello world" },
  ]);
  assert.deepEqual(
    conversation(last, { type: "failed", reason: "STOPPED" }).messages,
    space.messages,
  );
  assert.equal(space.messages.at(-1)?.text, "Hello ");
});

test("a final correction replaces only the last assistant message and respects a pending stop", () => {
  const sent = conversation(emptyChat, { type: "send", prompt: "Example" });
  const partial = conversation(sent, { type: "message", text: "partial" });
  const correction = { type: "replace", text: "final" } as const;
  const expected = [
    { role: "user", text: "Example" },
    { role: "assistant", text: "final" },
  ];
  assert.deepEqual(conversation(partial, correction).messages, expected);
  const pending = conversation(conversation(partial, { type: "stop" }), correction);
  assert.deepEqual(pending.messages, partial.messages);
  assert.deepEqual(conversation(pending, { type: "done" }).messages, expected);
  assert.deepEqual(
    conversation(pending, { type: "failed", reason: "STOPPED" }).messages,
    partial.messages,
  );
});
