import assert from "node:assert/strict";
import type { AgentEvent } from "@kipivo/client/agent";
import { afterEach, test, vi } from "vitest";
import { defaultModel, selectModel, type ModelSelection } from "./models.js";
import { createSession } from "./session.js";
import type { Transport } from "./transport.js";

async function open() {
  const events: AgentEvent[] = [];
  const writes: { id: string; type: string; message?: string; level?: string }[] = [];
  let channel!: Parameters<Transport["start"]>[1];
  let exit = Promise.withResolvers<void>();
  const stop = vi.fn(async () => {
    exit.reject("STOPPED");
    return true;
  });
  const write = vi.fn(async (line: string) => {
    assert.doesNotMatch(line, /[\r\n\0]/);
    writes.push(JSON.parse(line));
  });
  const start = vi.fn<Transport["start"]>((launch, emit) => {
    assert.equal(launch.kind, "pi");
    channel = emit;
    exit = Promise.withResolvers<void>();
    return { stop, write, exited: exit.promise };
  });
  const reset = vi.fn<Transport["reset"]>(async () => null);
  const requestAccess = vi.fn<Transport["requestAccess"]>(async () => true);
  const chat = createSession(
    {
      start,
      choose: async () => null,
      reset,
      requestAccess,
      stopPrevious: async () => false,
    },
    false,
  );
  await chat.newChat(false, "pi");
  const send = (message = "example") => chat.sendMessage(message, (event) => events.push(event));
  const ready = () => channel({ type: "ready", cwd: "/example" });
  const raw = (line: string) => channel({ type: "stdout", line });
  const emit = (value: object) => raw(JSON.stringify(value));
  const response = (options: object = {}) => {
    const request = writes.at(-1)!;
    emit({ type: "response", id: request.id, command: request.type, success: true, ...options });
  };
  const chunk = (delta: unknown) =>
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
  const end = (text: string, stopReason = "stop") =>
    emit({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason,
        errorMessage: "private",
        content: [
          { type: "thinking", thinking: "private" },
          { type: "text", text },
        ],
      },
    });
  const settled = (aborted = false) => emit({ type: "agent_settled", aborted });
  async function ask() {
    const turn = send();
    if (writes.length === 0) ready();
    await Promise.resolve();
    response({ data: { disposition: "started" } });
    return turn;
  }
  return {
    chat,
    requestAccess,
    reset,
    send,
    start,
    stop,
    write,
    writes,
    ready,
    events,
    emit,
    raw,
    response,
    chunk,
    end,
    settled,
    ask,
    fail: (reason: unknown) => exit.reject(reason),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test("Pi streams only assistant text, waits through retries and reuses one process without ACP", async () => {
  const h = await open();
  assert.equal(h.start.mock.calls.length, 0);
  const first = h.send('  one\ntwo\u2028"three"  ');
  assert.equal(h.writes.length, 0);
  h.ready();
  await Promise.resolve();
  assert.deepEqual(h.writes, [{ id: "1", type: "prompt", message: 'one\ntwo\u2028"three"' }]);
  h.response({ id: "stale", success: false });
  h.response({ data: { disposition: "started" } });
  h.emit({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", delta: "private" },
  });
  h.emit({ type: "message_end", message: { role: "user", content: "private" } });
  h.end("", "toolUse");
  h.emit({ type: "tool_execution_start", args: { path: "private" } });
  h.emit({ type: "tool_execution_end", result: "private" });
  h.emit({
    type: "message_end",
    message: { role: "toolResult", content: [{ type: "text", text: "private" }] },
  });
  h.end("private", "error");
  h.emit({ type: "agent_end", messages: ["private"] });
  await assert.rejects(h.chat.newChat(), (reason) => reason === "CHAT_BUSY");
  h.emit({ type: "auto_retry_start", errorMessage: "private" });
  h.chunk("Hello");
  h.chunk(" world");
  h.end("Hello world");
  h.settled();
  await first.finished;
  assert.equal(await h.chat.chooseFolder(), null);
  const next = await h.ask();
  assert.equal(await first.stop(), false);
  assert.notEqual(h.writes[0]?.id, h.writes[1]?.id);
  h.end("Second");
  h.settled();
  await next.finished;
  assert.equal(h.start.mock.calls.length, 1);
  assert.deepEqual(h.events, [
    { type: "working" },
    { type: "message", text: "Hello" },
    { type: "delta", text: " world" },
    { type: "message", text: "Second" },
  ]);
  await h.chat.newChat(false, "codex");
  assert.equal(h.stop.mock.calls.length, 1);
});

test("a fast run can settle before its prompt response and correct an earlier partial message", async () => {
  const h = await open();
  const turn = h.send();
  h.ready();
  await Promise.resolve();
  h.chunk("partial");
  h.end("complete");
  h.settled();
  assert.throws(
    () => h.send(),
    (reason) => reason === "CHAT_BUSY",
  );
  h.response();
  await turn.finished;
  h.chunk("late");
  assert.deepEqual(h.events, [
    { type: "message", text: "partial" },
    { type: "replace", text: "complete" },
  ]);
});

test("abort and settlement can arrive in either order and cannot affect a follow-up", async () => {
  for (const abortFirst of [true, false]) {
    const h = await open();
    const turn = await h.ask();
    assert.equal(await turn.stop(), true);
    assert.equal(await turn.stop(), false);
    assert.deepEqual(h.writes.at(-1), { id: "2", type: "abort" });
    if (abortFirst) h.response();
    else h.settled(true);
    assert.throws(
      () => h.send(),
      (reason) => reason === "CHAT_BUSY",
    );
    if (abortFirst) h.settled(true);
    else h.response();
    await assert.rejects(turn.finished, (reason) => reason === "STOPPED");
    const next = await h.ask();
    assert.equal(await turn.stop(), false);
    h.response({ id: "2", command: "abort", success: false });
    h.end("next");
    h.settled();
    await next.finished;
    assert.equal(h.start.mock.calls.length, 1);
    assert.equal(h.stop.mock.calls.length, 0);
  }
});

test("cancellation before acceptance waits to abort and honours an already completed reply", async () => {
  const h = await open();
  const turn = h.send();
  h.ready();
  await Promise.resolve();
  await turn.stop();
  assert.equal(h.writes.length, 1);
  h.response();
  assert.equal(h.writes.at(-1)?.type, "abort");
  h.end("done");
  h.settled();
  h.response();
  await turn.finished;
});

test("startup, abort and prompt deadlines close a stuck process and require a fresh session", async () => {
  vi.useFakeTimers();
  for (const stage of ["startup", "abort", "prompt"]) {
    const h = await open();
    const turn = stage === "startup" ? h.send() : await h.ask();
    const failure = stage === "abort" ? "STOPPED" : "PI_TIMEOUT";
    const done = assert.rejects(turn.finished, (reason) => reason === failure);
    if (stage === "abort") await turn.stop();
    await vi.advanceTimersByTimeAsync(
      stage === "abort" ? 2_000 : stage === "startup" ? 30_000 : 600_000,
    );
    await done;
    assert.equal(h.stop.mock.calls.length, 1);
    assert.throws(
      () => h.send(),
      (reason) => reason === "PI_DISCONNECTED",
    );
  }
});

test("a stop before admission and an unexpected process exit never leak diagnostics", async () => {
  const h = await open();
  h.stop.mockResolvedValueOnce(false);
  const first = h.send();
  await first.stop();
  await assert.rejects(first.finished, (reason) => reason === "STOPPED");
  h.ready();
  assert.equal(h.stop.mock.calls.length, 2);
  assert.deepEqual(h.writes, []);
  for (const reason of ["PI_UNAVAILABLE", "PI_START_FAILED", new Error("private")]) {
    await h.chat.newChat();
    const turn = h.send();
    h.fail(reason);
    await assert.rejects(
      turn.finished,
      (code) => code === (typeof reason === "string" ? reason : "PI_FAILED"),
    );
  }
});

test("retrying setup launches Pi only on request and never replaces an established session", async () => {
  const h = await open();
  const missing = h.send();
  h.fail("PI_UNAVAILABLE");
  await assert.rejects(missing.finished, (code) => code === "PI_UNAVAILABLE");
  assert.equal(h.start.mock.calls.length, 1);
  const login = h.send();
  h.ready();
  await Promise.resolve();
  h.response({ success: false, error: "private" });
  await assert.rejects(login.finished, (code) => code === "PI_PROMPT_FAILED");
  assert.equal(h.start.mock.calls.length, 2);
  const first = h.send();
  h.ready();
  await Promise.resolve();
  h.response();
  h.end("first");
  h.settled();
  await first.finished;
  const rejected = h.send();
  await Promise.resolve();
  h.response({ success: false, error: "private" });
  await assert.rejects(rejected.finished, (code) => code === "PI_PROMPT_FAILED");
  const next = await h.ask();
  h.end("second");
  h.settled();
  await next.finished;
  assert.equal(h.start.mock.calls.length, 3);
  h.fail("PI_FAILED");
  await Promise.resolve();
  assert.throws(
    () => h.send(),
    (code) => code === "PI_DISCONNECTED",
  );
});

test("a reply is bounded across chunks, even before the final message arrives", async () => {
  const h = await open();
  const turn = await h.ask();
  const chunk = "x".repeat(4 * 1024 * 1024);
  h.chunk(chunk);
  h.chunk(chunk);
  h.chunk("x");
  await assert.rejects(turn.finished, (reason) => reason === "EVENT_TOO_LARGE");
  assert.equal(h.events.length, 2);
  assert.equal(h.stop.mock.calls.length, 1);
});

test("rejected, failed, truncated and empty replies never count as successful", async () => {
  for (const [kind, code] of [
    ["rejected", "PI_PROMPT_FAILED"],
    ["handled", "REPLY_INCOMPLETE"],
    ["error", "PI_FAILED"],
    ["length", "REPLY_INCOMPLETE"],
    ["empty", "REPLY_INCOMPLETE"],
    ["aborted", "STOPPED"],
  ]) {
    const h = await open();
    const turn = h.send();
    h.ready();
    await Promise.resolve();
    if (kind === "rejected") h.response({ success: false, error: "private" });
    else if (kind === "handled") h.response({ data: { disposition: "handled" } });
    else {
      h.response();
      if (kind === "empty") h.end(" ");
      else h.end("partial", kind);
      h.settled();
    }
    await assert.rejects(turn.finished, (reason) => reason === code);
    assert.ok(!JSON.stringify(h.events).includes("private"));
  }
});

test("invalid output, unexpected extension requests and failed writes close the affected channel", async () => {
  for (const kind of ["json", "extension", "delta", "write"]) {
    const h = await open();
    if (kind === "write") h.write.mockRejectedValueOnce(new Error("private"));
    const turn = h.send();
    h.ready();
    await Promise.resolve();
    if (kind === "json") h.raw("private");
    if (kind === "extension")
      h.emit({ type: "extension_ui_request", method: "confirm", id: "private" });
    if (kind === "delta") h.chunk({ text: "private" });
    await assert.rejects(turn.finished, (reason) => reason === "PI_FAILED");
    assert.equal(h.stop.mock.calls.length, 1);
    assert.deepEqual(h.events, []);
    assert.ok(h.writes.length <= 1);
  }
});

test("model changes wait for acknowledgement and never send a prompt to a rejected model", async () => {
  const h = await open();
  const send = (id: string) =>
    h.chat.sendMessage("example", () => {}, {
      selection: selectModel({ ...defaultModel("pi"), provider: "sample", id }),
    });
  const first = send("example-1");
  h.ready();
  await Promise.resolve();
  assert.deepEqual(h.writes, [
    { id: "1", type: "set_model", provider: "sample", modelId: "example-1" },
  ]);
  h.response({ id: "stale" });
  assert.equal(h.writes.length, 1);
  h.response();
  assert.equal(h.writes.at(-1)?.type, "prompt");
  h.response();
  h.end("first");
  h.settled();
  await first.finished;
  const follow = send("example-1");
  await Promise.resolve();
  assert.equal(h.writes.at(-1)?.type, "prompt");
  h.response();
  h.end("second");
  h.settled();
  await follow.finished;
  const rejected = send("example-2");
  await Promise.resolve();
  h.response({ success: false });
  await assert.rejects(rejected.finished, (reason) => reason === "PI_PROMPT_FAILED");
  const stopped = send("example-3");
  await Promise.resolve();
  assert.ok(await stopped.stop());
  h.response();
  await assert.rejects(stopped.finished, (reason) => reason === "STOPPED");
  assert.deepEqual(
    h.writes.map((w) => w.type),
    ["set_model", "prompt", "prompt", "set_model", "set_model"],
  );
  assert.equal(h.start.mock.calls.length, 1);
});

async function reasoningChat() {
  const h = await open();
  const provider = "example";
  const send = async (effort: ModelSelection["effort"], id = "one") => {
    const selection = selectModel({
      ...defaultModel("pi"),
      provider,
      id,
      levels: ["none", "low", "medium", "high", "xhigh"],
    });
    const turn = h.chat.sendMessage("example", () => {}, { selection: { ...selection, effort } });
    if (!h.writes.length) h.ready();
    await Promise.resolve();
    return turn;
  };
  function state(thinkingLevel: string, id = "one") {
    assert.equal(h.writes.at(-1)?.type, "get_state");
    h.response({ data: { model: { provider, id }, thinkingLevel } });
  }
  function apply(level: string) {
    assert.equal(h.writes.at(-1)?.type, "set_thinking_level");
    assert.equal(h.writes.at(-1)?.level, level);
    h.response();
    state(level);
  }
  async function finish(turn: Awaited<ReturnType<typeof send>>) {
    assert.equal(h.writes.at(-1)?.type, "prompt");
    h.response();
    h.end("reply");
    h.settled();
    await turn.finished;
  }
  return { ...h, send, state, apply, finish };
}

test("Pi verifies overrides, reuses the conversation and restores the original level", async () => {
  const h = await reasoningChat();
  const first = await h.send("xhigh");
  h.response();
  h.state("medium");
  h.response({ id: "stale" });
  h.apply("xhigh");
  await h.finish(first);
  const before = h.writes.length;
  await h.finish(await h.send("xhigh"));
  assert.equal(h.writes.length, before + 1);
  const off = await h.send("none");
  h.apply("off");
  await h.finish(off);
  const reset = await h.send(null);
  h.apply("medium");
  await h.finish(reset);
  const low = await h.send("low");
  h.apply("low");
  await h.finish(low);
  const switched = await h.send(null, "two");
  h.apply("medium");
  assert.equal(h.writes.at(-1)?.type, "set_model");
  h.response({ data: { provider: "example", id: "two" } });
  await h.finish(switched);
  assert.equal(h.start.mock.calls.length, 1);
});

test("Pi withholds prompts on unsupported, rejected or silently clamped levels", async () => {
  const h = await reasoningChat();
  const failed = (reason: unknown) => reason === "PI_EFFORT_FAILED";
  const clamped = await h.send("xhigh");
  h.response();
  h.state("medium");
  h.response();
  h.state("high");
  await assert.rejects(clamped.finished, failed);
  const rejected = await h.send("low");
  h.response({ success: false });
  await assert.rejects(rejected.finished, failed);
  for (const level of ["max", "ultra"] as const) {
    await assert.rejects((await h.send(level)).finished, failed);
  }
  assert.ok(h.writes.every((w) => w.type !== "prompt"));
  const reset = await h.send(null);
  h.apply("medium");
  await h.finish(reset);
});

test("stopping during Pi reasoning changes never releases a prompt or leaks the override", async () => {
  for (const duringReadback of [false, true]) {
    const h = await reasoningChat();
    const turn = await h.send("high");
    h.response();
    h.state("medium");
    if (duringReadback) h.response();
    assert.ok(await turn.stop());
    if (duringReadback) h.state("high");
    else h.response();
    await assert.rejects(turn.finished, (reason) => reason === "STOPPED");
    assert.ok(h.writes.every((w) => w.type !== "prompt"));
    const next = await h.send(null);
    h.apply("medium");
    await h.finish(next);
  }
});

test("a changed Pi provider starts a new process only when sending", async () => {
  const h = await open();
  const model = { ...defaultModel("pi"), provider: "second", id: "model" };
  const send = (text: string) =>
    h.chat.sendMessage(text, () => {}, { selection: selectModel(model) });
  const first = await h.ask();
  await assert.rejects(h.chat.switchSource(model), (reason) => reason === "CHAT_BUSY");
  h.end("first answer");
  h.settled();
  await first.finished;
  const failed = await h.ask();
  h.chunk("incomplete answer");
  h.end("error details", "error");
  h.settled();
  await assert.rejects(failed.finished);
  assert.throws(
    () => send("no switch"),
    (reason) => reason === "CHAT_UNAVAILABLE",
  );
  await h.chat.switchSource(model);
  assert.equal(h.reset.mock.calls.length, 1);
  assert.equal(h.stop.mock.calls.length, 1);
  assert.equal(h.start.mock.calls.length, 1);
  assert.throws(
    () => send("x".repeat(16000)),
    (reason) => reason === "CONTEXT_TOO_LONG",
  );
  assert.equal(h.start.mock.calls.length, 1);
  const rejected = send("not sent");
  h.ready();
  await Promise.resolve();
  assert.equal(h.writes.at(-1)?.type, "set_model");
  h.response({ success: false });
  await assert.rejects(rejected.finished, (reason) => reason === "PI_PROMPT_FAILED");
  const retry = send("retry");
  await Promise.resolve();
  h.response();
  const prompt = h.writes.at(-1)!.message!;
  assert.match(prompt, /example.*first answer.*retry$/s);
  assert.doesNotMatch(prompt, /incomplete answer|not sent|error details|private/);
  h.response();
  h.end("accepted");
  h.settled();
  await retry.finished;
  const next = send("same provider");
  await Promise.resolve();
  assert.equal(h.writes.at(-1)?.message, "same provider");
  h.response();
  h.end("done");
  h.settled();
  await next.finished;
  assert.equal(h.start.mock.calls.length, 2);
  await h.chat.newChat();
});

test("Pi cannot acknowledge a matching model ID on a different provider and receive the message", async () => {
  const h = await open();
  const model = { ...defaultModel("pi"), provider: "requested", id: "shared" };
  const turn = h.chat.sendMessage("not delivered", () => {}, { selection: selectModel(model) });
  h.ready();
  await Promise.resolve();
  h.response({ data: { provider: "other", id: model.id } });
  await assert.rejects(turn.finished, (reason) => reason === "PI_FAILED");
  assert.deepEqual(
    h.writes.map((w) => w.type),
    ["set_model"],
  );
  assert.equal(h.stop.mock.calls.length, 1);
});

test("a failed host reset keeps the old source and can rebuild its closed session", async () => {
  const h = await open();
  const first = await h.ask();
  h.end("original result");
  h.settled();
  await first.finished;
  h.reset.mockRejectedValueOnce("CHAT_BUSY");
  await assert.rejects(h.chat.newChat(), (code) => code === "CHAT_BUSY");
  const retry = h.send("follow up");
  h.ready();
  await Promise.resolve();
  assert.match(h.writes.at(-1)!.message!, /original result.*follow up$/s);
  h.response();
  h.end("continued");
  h.settled();
  await retry.finished;
  await h.chat.newChat();
});

test("changing Pi permissions replaces the process and restores only completed turns", async () => {
  const h = await open();
  const first = await h.ask();
  h.end("original");
  h.settled();
  await first.finished;
  assert.deepEqual(h.start.mock.calls[0]![0], { kind: "pi", access: "readOnly" });
  for (const [index, access] of (["workspaceWrite", "fullAccess", "readOnly"] as const).entries()) {
    h.requestAccess.mockImplementationOnce(async () => {
      assert.equal(h.stop.mock.calls.length, index + 1);
      return true;
    });
    assert.ok(await h.chat.requestAccess(access, "en"));
    assert.equal(h.start.mock.calls.length, index + 1);
    const turn = h.chat.sendMessage("continue", () => {}, { access });
    assert.deepEqual(h.start.mock.calls.at(-1)![0], { kind: "pi", access });
    h.ready();
    await Promise.resolve();
    assert.match(h.writes.at(-1)!.message!, /original.*continue$/s);
    h.response();
    h.end("done");
    h.settled();
    await turn.finished;
  }
  await h.chat.newChat();
});
