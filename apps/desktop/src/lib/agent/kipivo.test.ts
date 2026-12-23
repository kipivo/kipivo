import assert from "node:assert/strict";
import type { AgentEvent } from "@kipivo/client/agent";
import { test, vi } from "vitest";
import { invalidateKipivo } from "./kipivo.js";
import { builtinModel, selectModel } from "./models.js";
import { createSession } from "./session.js";
import type { Transport } from "./transport.js";

async function open() {
  const model = builtinModel({
    id: "connection",
    model: "demo",
    name: "Example",
    baseUrl: "http://localhost:5000/v1",
    hasKey: false,
    contextWindow: 8192,
  });
  const selection = selectModel(model);
  const events: AgentEvent[] = [];
  const receive = (event: AgentEvent) => events.push(event);
  let channel!: Parameters<Transport["start"]>[1];
  const writes: { id: number; type: string; text?: string }[] = [];
  const start = vi.fn<Transport["start"]>((_launch, emit) => {
    const exit = Promise.withResolvers<void>();
    channel = emit;
    return {
      exited: exit.promise,
      stop: async () => {
        exit.reject("STOPPED");
        return true;
      },
      write: async (line) => {
        writes.push(JSON.parse(line));
      },
    };
  });
  const chat = createSession(
    {
      start,
      reset: async () => null,
      choose: async () => null,
      requestAccess: async () => true,
      stopPrevious: async () => false,
    },
    false,
  );
  await chat.switchSource(model);
  const send = (text: string) => chat.sendMessage(text, receive, { selection });
  const ready = () => channel({ type: "ready", cwd: "/project" });
  const emit = (record: object) => channel({ type: "stdout", line: JSON.stringify(record) });
  async function first() {
    const turn = send("initial");
    ready();
    await Promise.resolve();
    emit({ id: 1, type: "message", text: "one" });
    emit({ id: 1, type: "done" });
    await turn.finished;
  }
  return { chat, start, send, first, ready, emit, events, writes, selection, receive };
}

test("native steps expose progress without file matches, links or page content", async () => {
  const h = await open();
  const turn = h.send("check");
  h.ready();
  await Promise.resolve();
  const expected = [];
  for (const [sequence, kind] of [
    [1, "search"],
    [2, "browser"],
  ] as const) {
    for (const status of ["running", "succeeded"]) {
      h.emit({
        id: 1,
        type: "step",
        sequence,
        kind,
        status,
        url: "hidden",
        text: "hidden",
        file: "hidden",
      });
      expected.push({ type: "step", step: { id: sequence, kind, status } });
    }
  }
  h.emit({ id: 1, type: "message", text: "ok" });
  h.emit({ id: 1, type: "done" });
  await turn.finished;
  assert.deepEqual(
    h.events.filter((event) => event.type === "step"),
    expected,
  );
  await h.chat.newChat();
});

test("the built-in agent aborts only the active request and isolates compaction from chat output", async () => {
  const h = await open();
  assert.throws(
    () => h.chat.compact(h.receive),
    (reason) => reason === "CHAT_UNAVAILABLE",
  );
  await h.first();
  const second = h.send("temporary");
  await Promise.resolve();
  assert.throws(
    () => h.chat.compact(h.receive),
    (reason) => reason === "CHAT_BUSY",
  );
  assert.equal(await second.stop(), true);
  h.emit({ type: "done", id: 2, error: "STOPPED" });
  await assert.rejects(second.finished, (reason) => reason === "STOPPED");
  const compact = h.chat.compact(h.receive);
  await Promise.resolve();
  assert.equal(await second.stop(), false);
  h.emit({ type: "message", id: 2, text: "late" });
  h.emit({ type: "compacting", id: 3 });
  const usage = { used: 42, window: 8192, estimated: true, compactions: 1, canCompact: false };
  h.emit({ id: 3, type: "usage", ...usage });
  h.emit({ type: "done", id: 3 });
  await compact.finished;
  assert.deepEqual(h.events, [
    { type: "message", text: "one" },
    { type: "compacting" },
    { type: "usage", usage },
  ]);
  assert.deepEqual(h.writes, [
    { id: 1, type: "prompt", provider: "connection", text: "initial" },
    { id: 2, type: "prompt", provider: "connection", text: "temporary" },
    { id: 2, type: "abort" },
    { id: 3, type: "compact" },
  ]);
  assert.equal(h.start.mock.calls.length, 1);
  await h.chat.newChat();
});

test("a permission change rebuilds from completed turns and a broken peer never silently starts over", async () => {
  const h = await open();
  await h.first();
  const failed = h.send("failed");
  await Promise.resolve();
  h.emit({ type: "done", id: 2, error: "KIPIVO_LIMIT" });
  await assert.rejects(failed.finished, (reason) => reason === "KIPIVO_LIMIT");
  assert.equal(await h.chat.requestAccess("workspaceWrite", "en"), true);
  const next = h.chat.sendMessage("continue", h.receive, {
    selection: h.selection,
    access: "workspaceWrite",
  });
  h.ready();
  await Promise.resolve();
  assert.deepEqual(
    h.start.mock.calls.map(([launch]) => launch),
    [
      { kind: "kipivo", access: "readOnly" },
      { kind: "kipivo", access: "workspaceWrite" },
    ],
  );
  const text = h.writes.at(-1)!.text!;
  assert.ok(text.includes("initial") && text.includes("one") && text.endsWith("continue"));
  assert.doesNotMatch(text, /failed/);
  h.emit({ id: 1, type: "message", text: "two" });
  h.emit({ id: 1, type: "done" });
  await next.finished;
  const summary = h.chat.compact(h.receive);
  await Promise.resolve();
  h.emit({ id: 2, type: "message", text: "private notes" });
  await assert.rejects(summary.finished, (reason) => reason === "KIPIVO_FAILED");
  assert.ok(!JSON.stringify(h.events).includes("private notes"));
  assert.throws(
    () =>
      h.chat.sendMessage("again", h.receive, { selection: h.selection, access: "workspaceWrite" }),
    (reason) => reason === "KIPIVO_DISCONNECTED",
  );
  assert.equal(h.start.mock.calls.length, 2);
  await h.chat.newChat();
});

test("development updates replace only the idle built-in worker and retain completed turns", async () => {
  const h = await open();
  invalidateKipivo();
  assert.equal(h.chat.needsRefresh, false);
  const first = h.send("initial");
  h.ready();
  await Promise.resolve();
  h.emit({ id: 1, type: "delta", text: "one" });
  invalidateKipivo();
  invalidateKipivo();
  assert.ok(h.chat.needsRefresh);
  await assert.rejects(h.chat.switchSource(h.selection.model), (e) => e === "CHAT_BUSY");
  h.emit({ id: 1, type: "done" });
  await first.finished;
  assert.equal(h.start.mock.calls.length, 1);
  await h.chat.switchSource(h.selection.model);
  assert.equal(h.chat.needsRefresh, false);
  assert.equal(h.writes.length, 1);
  const next = h.send("continue");
  h.ready();
  await Promise.resolve();
  assert.equal(h.start.mock.calls.length, 2);
  assert.equal(h.writes[1]!.id, 1);
  assert.ok(h.writes[1]!.text!.includes(JSON.stringify({ user: "initial", assistant: "one" })));
  h.emit({ id: 1, type: "message", text: "two" });
  h.emit({ id: 1, type: "done" });
  await next.finished;
  await h.chat.switchSource(h.selection.model);
  const third = h.send("again");
  await Promise.resolve();
  assert.equal(h.start.mock.calls.length, 2);
  assert.equal(h.writes[2]!.text, "again");
  h.emit({ id: 2, type: "message", text: "three" });
  h.emit({ id: 2, type: "done" });
  await third.finished;
  await h.chat.newChat();
});
