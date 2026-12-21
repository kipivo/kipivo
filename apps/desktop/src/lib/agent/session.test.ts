import assert from "node:assert/strict";
import type { AgentEvent } from "@kipivo/client/agent";
import { test, vi } from "vitest";
import { defaultModel, selectModel } from "./models.ts";
import { createSession } from "./session.ts";
import type { Transport } from "./transport.ts";

function host() {
  const launches: Parameters<Transport["start"]>[0][] = [];
  let emit: Parameters<Transport["start"]>[1];
  let exit: ReturnType<typeof Promise.withResolvers<void>>;
  const stop = vi.fn(async () => {
    exit.reject("STOPPED");
    return true;
  });
  const transport: Transport = {
    start(launch, callback) {
      emit = callback;
      exit = Promise.withResolvers<void>();
      launches.push(launch);
      return { exited: exit.promise, stop, write: async () => assert.fail() };
    },
    reset: async () => null,
    choose: async () => null,
    requestAccess: async () => assert.fail(),
    stopPrevious: async () => false,
  };
  return {
    transport,
    launches,
    stop,
    emit: (record: object) => emit({ type: "stdout", line: JSON.stringify(record) }),
    raw: (line: string) => emit({ type: "stdout", line }),
    thread: (id = "ab-12") =>
      emit({ type: "stdout", line: JSON.stringify({ type: "thread.started", thread_id: id }) }),
    message: (text: string) =>
      emit({
        type: "stdout",
        line: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }),
      }),
    finish: () => exit.resolve(),
    fail: () => exit.reject("CODEX_FAILED"),
  };
}

test("the manager validates input, serializes turns and ignores stale stops", async () => {
  const h = host();
  const chat = createSession(h.transport, false);
  const send = (text: string) => chat.sendMessage(text, () => {});
  await assert.rejects(chat.newChat(false, "acp"), (code) => code === "ACP_UNAVAILABLE");
  for (const input of [" ", "x".repeat(16001)])
    assert.throws(
      () => send(input),
      (code) => code === "INVALID_PROMPT",
    );
  assert.deepEqual(h.launches, []);
  const first = send("  example  ");
  assert.throws(
    () => send("second"),
    (code) => code === "CHAT_BUSY",
  );
  await assert.rejects(chat.chooseFolder(), (code) => code === "CHAT_BUSY");
  await assert.rejects(chat.newChat(), (code) => code === "CHAT_BUSY");
  h.thread();
  h.message("one");
  h.emit({ type: "turn.completed" });
  h.finish();
  await first.finished;
  const second = send("second");
  assert.equal(await first.stop(), false);
  assert.equal(h.stop.mock.calls.length, 0);
  assert.equal(await second.stop(), true);
  await assert.rejects(second.finished, (code) => code === "STOPPED");
  assert.deepEqual(h.launches, [
    { kind: "codex", access: "readOnly", prompt: "example", resume: null },
    { kind: "codex", access: "readOnly", prompt: "second", resume: "ab-12" },
  ]);
});

test("permission changes are exclusive and keep the current Codex thread", async () => {
  const h = host();
  const decision = Promise.withResolvers<boolean>();
  const request = vi
    .fn<Transport["requestAccess"]>()
    .mockReturnValueOnce(decision.promise)
    .mockResolvedValue(false);
  h.transport.requestAccess = request;
  const chat = createSession(h.transport, false);
  const initial = chat.sendMessage("inspect", () => {});
  await assert.rejects(chat.requestAccess("fullAccess", "en"), (code) => code === "CHAT_BUSY");
  h.thread();
  h.message("ready");
  h.emit({ type: "turn.completed" });
  h.finish();
  await initial.finished;

  const pending = chat.requestAccess("workspaceWrite", "zh-CN");
  await assert.rejects(chat.newChat(), (code) => code === "CHAT_BUSY");
  await assert.rejects(chat.requestAccess("fullAccess", "en"), (code) => code === "CHAT_BUSY");
  assert.throws(
    () => chat.sendMessage("wait", () => {}),
    (code) => code === "CHAT_BUSY",
  );
  decision.resolve(true);
  assert.equal(await pending, true);
  assert.equal(await chat.requestAccess("fullAccess", "en"), false);
  assert.deepEqual(request.mock.calls, [
    ["workspaceWrite", "zh-CN"],
    ["fullAccess", "en"],
  ]);
  const selection = selectModel({
    ...defaultModel("codex"),
    id: "gpt-example",
    defaultEffort: "high",
    supportsFast: true,
  });
  const follow = chat.sendMessage("apply", () => {}, {
    access: "workspaceWrite",
    selection: { ...selection, fast: true },
  });
  assert.deepEqual(h.launches.at(-1), {
    kind: "codex",
    access: "workspaceWrite",
    model: { id: "gpt-example", effort: "high", fast: true },
    prompt: "apply",
    resume: "ab-12",
  });
  h.fail();
  await assert.rejects(follow.finished);

  await chat.newChat(false, "pi");
  await assert.rejects(
    chat.requestAccess("fullAccess", "en"),
    (code) => code === "ACCESS_REQUIRED",
  );
  assert.throws(
    () => chat.sendMessage("apply", () => {}, { access: "workspaceWrite" }),
    (code) => code === "ACCESS_REQUIRED",
  );
  assert.equal(request.mock.calls.length, 2);
  assert.equal(h.launches.length, 2);
});

test("only a fully delivered, successful Codex reply advances the private thread ID", async () => {
  const h = host();
  const chat = createSession(h.transport, false);
  const events: AgentEvent[] = [];
  const start = () => chat.sendMessage("example", (event) => events.push(event)).finished;
  const first = start();
  h.thread();
  h.emit({ type: "item.started", item: { type: "command_execution", command: "private" } });
  for (const type of [
    "command_execution",
    "reasoning",
    "file_change",
    "mcp_tool_call",
    "user_message",
  ])
    h.emit({ type: "item.completed", item: { type, text: "private" } });
  h.message("  answer ");
  h.emit({ type: "turn.completed" });
  h.finish();
  await first;
  assert.deepEqual(events, [{ type: "working" }, { type: "message", text: "answer" }]);
  for (const kind of ["empty", "partial", "late", "failed"]) {
    const pending = start();
    h.thread("cd-34");
    h.message(kind === "empty" ? " " : "answer");
    if (kind !== "partial") h.emit({ type: "turn.completed" });
    if (kind === "late") h.message("late");
    if (kind === "failed") h.fail();
    else h.finish();
    await assert.rejects(pending, (code) => code === "CODEX_FAILED");
  }
  assert.equal(await chat.chooseFolder(), null);
  const resumed = start();
  h.fail();
  await assert.rejects(resumed);
  for (const launch of h.launches.slice(1))
    assert.deepEqual(launch, {
      kind: "codex",
      access: "readOnly",
      prompt: "example",
      resume: "ab-12",
    });
  h.transport.choose = async () => "new";
  assert.equal(await chat.chooseFolder(), "new");
  const last = start();
  h.fail();
  await assert.rejects(last);
  assert.deepEqual(h.launches.at(-1), {
    kind: "codex",
    access: "readOnly",
    prompt: "example",
    resume: null,
  });
});

test("a pending reset excludes a second reset and sends, even when the picker fails", async () => {
  const h = host();
  const selection = Promise.withResolvers<string | null>();
  h.transport.choose = () => selection.promise;
  const chat = createSession(h.transport, false);
  const choosing = chat.chooseFolder();
  await assert.rejects(chat.newChat(), (code) => code === "CHAT_BUSY");
  assert.throws(
    () => chat.sendMessage("example", () => {}),
    (code) => code === "CHAT_BUSY",
  );
  selection.reject("FOLDER_OPEN_FAILED");
  await assert.rejects(choosing, (code) => code === "FOLDER_OPEN_FAILED");
  assert.equal(await chat.newChat(), null);
});

test("malformed Codex records fail closed and cannot become a resume argument", async () => {
  for (const line of [
    "not json",
    "[]",
    "null",
    ...["", "a/b", "--last", "abc\n", "a".repeat(65)].map((thread_id) =>
      JSON.stringify({ type: "thread.started", thread_id }),
    ),
    JSON.stringify({ type: "turn.failed", error: "private" }),
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: {} } }),
  ]) {
    const h = host();
    const chat = createSession(h.transport, false);
    const turn = chat.sendMessage("test", () => assert.fail());
    h.raw(line);
    h.message("discard");
    await assert.rejects(turn.finished, (code) => code === "CODEX_FAILED");
    assert.equal(h.stop.mock.calls.length, 1);
  }
});

test("a Codex turn requires exactly one thread ID", async () => {
  for (const count of [0, 2]) {
    const h = host();
    const chat = createSession(h.transport, false);
    const turn = chat.sendMessage("test", () => {});
    for (let i = 0; i < count; i++) h.thread();
    h.message("hello");
    h.emit({ type: "turn.completed" });
    h.finish();
    await assert.rejects(turn.finished, (code) => code === "CODEX_FAILED");
  }
});

test("switches never share interrupted turns or lose a resumable thread on cancellation", async () => {
  const h = host();
  const chat = createSession(h.transport, false);
  const send = (text: string) => chat.sendMessage(text, () => {});
  const original = defaultModel("codex");
  const other = defaultModel("pi");
  const stopped = send("stop this");
  h.thread();
  h.message("partial");
  await stopped.stop();
  await assert.rejects(stopped.finished, (reason) => reason === "STOPPED");
  const failed = send("fail this");
  h.thread();
  h.message("incomplete");
  h.fail();
  await assert.rejects(failed.finished);
  assert.equal(chat.needsHistoryConsent(other), false);
  const completed = send("keep this");
  h.thread("ab-78");
  h.message("usable");
  h.emit({ type: "turn.completed" });
  h.finish();
  await completed.finished;
  assert.equal(chat.needsHistoryConsent(other), true);
  assert.equal(await chat.chooseFolder(), null);
  assert.equal(chat.needsHistoryConsent(other), true);
  await chat.switchSource(other, true);
  assert.equal(chat.needsHistoryConsent(original), false);
  await chat.switchSource(original);
  const follow = send("continue");
  assert.deepEqual(h.launches.at(-1), {
    kind: "codex",
    access: "readOnly",
    prompt: "continue",
    resume: "ab-78",
  });
  h.fail();
  await assert.rejects(follow.finished);
  await chat.switchSource(other);
  h.transport.choose = async () => "different";
  await chat.chooseFolder();
  await chat.switchSource(original);
  const clean = send("fresh");
  assert.deepEqual(h.launches.at(-1), {
    kind: "codex",
    access: "readOnly",
    prompt: "fresh",
    resume: null,
  });
  h.fail();
  await assert.rejects(clean.finished);
});
