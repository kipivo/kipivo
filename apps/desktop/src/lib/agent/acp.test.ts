import assert from "node:assert/strict";
import { ClientContext, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import type { AgentEvent } from "@kipivo/client/agent";
import { afterEach, test, vi } from "vitest";
import { createSession } from "./session.js";
import type { Transport } from "./transport.js";

// Only the native transport is simulated. The real SDK must validate, dispatch and
// correlate JSON-RPC messages on the same channel across prompts.
async function open() {
  const responses: { id: string; result?: unknown; error?: { code: number } }[] = [];
  const writes: { id?: number; method: string; params: unknown }[] = [];
  const exit = Promise.withResolvers<void>();
  const prompted = Promise.withResolvers<void>();
  let emit: Parameters<Transport["start"]>[1];
  let channel = 0;
  let promptId: number | undefined;
  let version: number = PROTOCOL_VERSION;
  const record = (body: object) =>
    emit({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", ...body }) });
  const result = (id: number | undefined, result: object) => record({ id, result });
  const update = (update: object, sessionId = "private-session") =>
    record({ method: "session/update", params: { sessionId, update } });
  const chunk = (text: string, sessionId?: string) =>
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, sessionId);
  const stop = vi.fn(async () => {
    exit.reject("STOPPED");
    return true;
  });
  const transport: Transport = {
    start(launch, callback) {
      assert.deepEqual(launch, { kind: "external" });
      emit = callback;
      channel++;
      return {
        exited: exit.promise,
        stop,
        async write(text) {
          const request = JSON.parse(text);
          if (!request.method) {
            responses.push(request);
            return;
          }
          writes.push(request);
          assert.equal(request.jsonrpc, "2.0");
          switch (request.method) {
            case "initialize":
              return result(request.id, { protocolVersion: version, agentCapabilities: {} });
            case "session/new":
              return result(request.id, { sessionId: "private-session" });
            case "session/prompt":
              promptId = request.id;
              prompted.resolve();
              return;
            case "session/cancel":
              return;
            default:
              assert.fail();
          }
        },
      };
    },
    reset: async () => null,
    choose: async () => null,
    requestAccess: async () => assert.fail(),
    stopPrevious: async () => false,
  };
  const chat = createSession(transport, true);
  await chat.newChat(false, "acp");
  const events: AgentEvent[] = [];
  const dispatch = (event: AgentEvent) => events.push(event);
  const send = () => chat.sendMessage("example", dispatch);
  return {
    send,
    chat,
    events,
    writes,
    stop,
    record,
    responses,
    raw: (line: string) => emit({ type: "stdout", line }),
    update,
    chunk,
    exit,
    prompted: prompted.promise,
    ready: () => emit({ type: "ready", cwd: "/example/project" }),
    wrongVersion: () => {
      version = 999;
    },
    end: (stopReason = "end_turn") => result(promptId, { stopReason }),
    failed: () => record({ id: promptId, error: { code: -32603, message: "private" } }),
    starts: () => channel,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("the ACP client negotiates once, streams text, and keeps the session on a cancelled picker", async () => {
  const h = await open();
  assert.equal(h.starts(), 0);
  const first = h.send();
  assert.equal(h.writes.length, 0);
  h.ready();
  await h.prompted;
  assert.deepEqual(
    h.writes.map(({ method, params }) => [method, params]),
    [
      ["initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} }],
      ["session/new", { cwd: "/example/project", mcpServers: [] }],
      [
        "session/prompt",
        { sessionId: "private-session", prompt: [{ type: "text", text: "example" }] },
      ],
    ],
  );
  h.chunk("wrong", "previous");
  h.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private" } });
  h.update({ sessionUpdate: "tool_call_update", rawOutput: "private" });
  h.update({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: "private" } });
  h.update({ sessionUpdate: "tool_call", toolCallId: "tool", title: "" });
  h.chunk("one");
  h.chunk(" two");
  h.end();
  await first.finished;
  assert.deepEqual(h.events, [
    { type: "working" },
    { type: "delta", text: "one" },
    { type: "delta", text: " two" },
  ]);
  assert.equal(await h.chat.chooseFolder(), null);
  const second = h.send();
  await vi.waitFor(() => assert.equal(h.writes.length, 4));
  assert.equal(h.starts(), 1);
  assert.equal(h.writes.at(-1)?.method, "session/prompt");
  assert.equal(await first.stop(), false);
  h.chunk("answer");
  h.end();
  await second.finished;
  await h.chat.newChat(false, "codex");
  assert.equal(h.stop.mock.calls.length, 1);
});

test("a cooperative cancel keeps the connection and never cancels a subsequent prompt", async () => {
  const h = await open();
  const turn = h.send();
  h.ready();
  await h.prompted;
  assert.equal(await turn.stop(), true);
  assert.equal(h.writes.at(-1)?.method, "session/cancel");
  assert.deepEqual(h.writes.at(-1)?.params, { sessionId: "private-session" });
  h.end("cancelled");
  await assert.rejects(turn.finished, (code) => code === "STOPPED");
  const next = h.send();
  await vi.waitFor(() => assert.equal(h.writes.length, 5));
  assert.equal(await turn.stop(), false);
  h.chunk("answer");
  h.end();
  await next.finished;
  assert.equal(h.stop.mock.calls.length, 0);
  assert.equal(h.starts(), 1);
  await h.chat.newChat();
});

test("a hung agent is terminated after a short cancellation grace period", async () => {
  const h = await open();
  vi.useFakeTimers();
  const turn = h.send();
  h.ready();
  await h.prompted;
  const done = assert.rejects(turn.finished, (code) => code === "STOPPED");
  await turn.stop();
  assert.equal(h.stop.mock.calls.length, 0);
  await vi.advanceTimersByTimeAsync(2_000);
  await done;
  assert.equal(h.stop.mock.calls.length, 1);
  assert.throws(
    () => h.send(),
    (code) => code === "ACP_DISCONNECTED",
  );
});

test("initialization is interruptible and time limited, including before the channel opens", async () => {
  for (const reason of ["STOPPED", "ACP_TIMEOUT", "ACP_UNAVAILABLE", "ACP_FAILED"]) {
    const h = await open();
    vi.useFakeTimers();
    const turn = h.send();
    const done = assert.rejects(turn.finished, (code) => code === reason);
    if (reason === "STOPPED") await turn.stop();
    if (reason === "ACP_TIMEOUT") await vi.advanceTimersByTimeAsync(30_000);
    if (reason === "ACP_UNAVAILABLE") h.exit.reject(reason);
    if (reason === "ACP_FAILED") {
      h.wrongVersion();
      h.ready();
    }
    await done;
    assert.ok(h.writes.every((request) => request.method === "initialize"));
    vi.useRealTimers();
  }
});

test("only a complete nonempty ACP turn succeeds and errors stay public", async () => {
  for (const cause of ["empty", "max_tokens", "error", "exit", "timeout"]) {
    const h = await open();
    vi.useFakeTimers();
    const turn = h.send();
    h.ready();
    await h.prompted;
    const code =
      cause === "empty" || cause === "max_tokens"
        ? "REPLY_INCOMPLETE"
        : cause === "timeout"
          ? "ACP_TIMEOUT"
          : "ACP_FAILED";
    const done = assert.rejects(turn.finished, (reason) => reason === code);
    h.chunk(cause === "empty" ? " " : "partial");
    if (cause === "timeout") await vi.advanceTimersByTimeAsync(600_000);
    else if (cause === "error") h.failed();
    else if (cause === "exit") h.exit.reject(new Error("private"));
    else h.end(cause === "empty" ? "end_turn" : cause);
    await done;
    await h.chat.newChat();
    vi.useRealTimers();
  }
});

test("a late cancel failure cannot disconnect another turn with the same event sink", async () => {
  const h = await open();
  const cancellation = Promise.withResolvers<void>();
  vi.spyOn(ClientContext.prototype, "notify").mockImplementationOnce(() => cancellation.promise);
  const first = h.send();
  h.ready();
  await h.prompted;
  const stopping = first.stop();
  h.chunk("one");
  h.end();
  await first.finished;
  const next = h.send();
  await vi.waitFor(() => assert.equal(h.writes.length, 4));
  cancellation.reject(new Error("late"));
  await stopping;
  h.chunk("two");
  h.end();
  await next.finished;
  assert.equal(h.stop.mock.calls.length, 0);
  assert.deepEqual(h.events, [
    { type: "delta", text: "one" },
    { type: "delta", text: "two" },
  ]);
  await h.chat.newChat();
});

test("a process admitted after an early stop is stopped before initialization", async () => {
  const h = await open();
  h.stop.mockResolvedValueOnce(false);
  const turn = h.send();
  await turn.stop();
  await assert.rejects(turn.finished, (reason) => reason === "STOPPED");
  h.ready();
  assert.equal(h.stop.mock.calls.length, 2);
  assert.equal(h.writes.length, 0);
});

test("permission, filesystem, terminal and extension requests never grant client capabilities", async () => {
  const h = await open();
  const turn = h.send();
  h.ready();
  await h.prompted;
  h.record({
    id: "p",
    method: "session/request_permission",
    params: { options: [{ kind: "allow_always" }] },
  });
  const methods = ["fs/read_text_file", "fs/write_text_file", "terminal/create", "_extension"];
  for (const method of methods) h.record({ id: method, method, params: { path: "private" } });
  await vi.waitFor(() => assert.equal(h.responses.length, methods.length + 1));
  assert.deepEqual(h.responses.find((r) => r.id === "p")?.result, {
    outcome: { outcome: "cancelled" },
  });
  for (const method of methods)
    assert.equal(h.responses.find((r) => r.id === method)?.error?.code, -32601);
  assert.equal(JSON.stringify(h.responses).includes("private"), false);
  assert.deepEqual(h.events, []);
  h.chunk("answer");
  h.end();
  await turn.finished;
  await h.chat.newChat();
});

test("a declined permission updates only the matching step without exposing the request", async () => {
  const h = await open();
  const turn = h.send();
  h.ready();
  await h.prompted;
  h.update({ sessionUpdate: "tool_call", kind: "edit", toolCallId: "opaque-id", title: "private" });
  for (const sessionId of ["other", "private-session"]) {
    h.record({
      id: sessionId === "other" ? 10 : 11,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: {
          toolCallId: sessionId === "other" ? "unrelated" : "opaque-id",
          title: "private",
          rawInput: "private",
        },
        options: [{ kind: "allow_always" }],
      },
    });
  }
  h.update({ sessionUpdate: "tool_call_update", toolCallId: "opaque-id", status: "completed" });
  await vi.waitFor(() => assert.equal(h.responses.length, 2));
  assert.deepEqual(h.events, [
    { type: "step", step: { id: 1, kind: "edit", status: "running" } },
    { type: "step", step: { id: 1, kind: "edit", status: "denied" } },
  ]);
  h.chunk("answer");
  h.end();
  await turn.finished;
  await h.chat.newChat();
});

test("malformed or non-JSON-RPC output closes the channel without diagnostics", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const line of [
    "invalid private",
    "[]",
    "null",
    '{"id":1,"result":{}}',
    '{"jsonrpc":"2.0","id":"private","result":{}}',
    '{"jsonrpc":"2.0","id":1}',
  ]) {
    const h = await open();
    const turn = h.send();
    h.ready();
    await h.prompted;
    h.raw(line);
    await assert.rejects(turn.finished, (reason) => reason === "ACP_FAILED");
    assert.equal(h.stop.mock.calls.length, 1);
    assert.deepEqual(h.events, []);
  }
  assert.equal(logged.mock.calls.length, 0);
});

test("reset can retry a failed IPC stop and cannot orphan an interactive process", async () => {
  const h = await open();
  const first = h.send();
  h.ready();
  await h.prompted;
  h.chunk("done");
  h.end();
  await first.finished;
  h.stop.mockRejectedValueOnce(new Error("private"));
  await assert.rejects(h.chat.newChat(), (reason) => reason === "STOP_FAILED");
  await h.chat.newChat(false, "codex");
  assert.equal(h.stop.mock.calls.length, 2);
});

test("a malformed record between prompts tears down the idle process", async () => {
  const h = await open();
  const first = h.send();
  h.ready();
  await h.prompted;
  h.chunk("done");
  h.end();
  await first.finished;
  h.raw("invalid");
  await vi.waitFor(() => assert.equal(h.stop.mock.calls.length, 1));
  assert.throws(
    () => h.send(),
    (reason) => reason === "ACP_DISCONNECTED",
  );
  await h.chat.newChat();
});
