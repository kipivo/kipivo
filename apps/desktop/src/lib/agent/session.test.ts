import assert from "node:assert/strict";
import type { AgentEvent } from "@kipivo/client/agent";
import { test, vi } from "vitest";
import { defaultModel, selectModel } from "./models.js";
import { createSession } from "./session.js";
import type { Transport } from "./transport.js";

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
  const chat = createSession(h.transport, true);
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

  await chat.newChat(false, "acp");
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
  const completed = send("keep this");
  h.thread("ab-78");
  h.message("usable");
  h.emit({ type: "turn.completed" });
  h.finish();
  await completed.finished;
  assert.equal(await chat.chooseFolder(), null);
  await chat.switchSource(other);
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

test("assignments never inherit private provider handles and return visible evidence to the primary", async () => {
  const h = host();
  const chat = createSession(h.transport, false);
  const send = async (text: string, id: string, answer: string, context?: string) => {
    const turn = chat.sendMessage(text, () => {}, { context });
    h.thread(id);
    h.message(answer);
    h.emit({ type: "turn.completed" });
    h.finish();
    await turn.finished;
    const launch = h.launches.at(-1)!;
    assert.equal(launch.kind, "codex");
    return launch;
  };
  await send("plan", "a1", "planned", "one-time-attachment");
  const release = await chat.assign(defaultModel("codex"));
  const developer = await send("build", "a2", "implemented");
  assert.equal(developer.resume, null);
  assert.match(developer.prompt, /planned/);
  assert.doesNotMatch(developer.prompt, /one-time-attachment/);
  await release();
  const returnToOwner = await chat.assign(defaultModel("codex"));
  const review = await send("review", "a3", "accepted");
  assert.equal(review.resume, null);
  assert.match(review.prompt, /implemented/);
  await returnToOwner();
  const owner = await send("follow up", "a1", "done");
  assert.equal(owner.resume, "a1");
  assert.match(owner.prompt, /implemented.*\n.*accepted/);
  assert.doesNotMatch(owner.prompt, /planned|one-time-attachment/);
  await assert.rejects(chat.assign(defaultModel("acp")), (reason) => reason === "ACCESS_REQUIRED");
});

test("restoring quoted history cannot bypass the prompt or image limits", async () => {
  const h = host();
  const chat = createSession(h.transport, false);
  await chat.newChat(false, "codex", [{ user: "old", assistant: "evidence" }]);
  assert.throws(
    () => chat.sendMessage("current", () => {}, { context: "x".repeat(16000) }),
    (e) => e === "CONTEXT_TOO_LONG",
  );
  assert.throws(
    () =>
      chat.sendMessage("current", () => {}, {
        image: { type: "image", data: "abcd", mimeType: "image/png" },
      }),
    (e) => e === "INVALID_PROMPT",
  );
  assert.equal(h.launches.length, 0);
  const turn = chat.sendMessage("current", () => {});
  const launch = h.launches[0]!;
  assert.equal(launch.kind, "codex");
  assert.equal(launch.resume, null);
  assert.match(launch.prompt, /evidence/);
  await turn.stop();
  await assert.rejects(turn.finished, (e) => e === "STOPPED");
});

test("failed provider close during source switch replaces the stale interactive provider", async () => {
  let starts = 0;
  let exits: ReturnType<typeof Promise.withResolvers<void>>[] = [];
  const transport: Transport = {
    start(_launch, callback) {
      starts++;
      const exit = Promise.withResolvers<void>();
      exits.push(exit);
      queueMicrotask(() => callback({ type: "ready", cwd: "/project" }));
      return {
        exited: exit.promise,
        stop: async () => {
          if (starts === 1) throw "STOP_FAILED";
          exit.reject("STOPPED");
          return true;
        },
        write: async (line) => {
          const parsed = JSON.parse(line) as { id: number; type: string };
          if (parsed.type === "prompt") {
            callback({
              type: "stdout",
              line: JSON.stringify({ id: parsed.id, type: "message", text: "ok" }),
            });
            callback({ type: "stdout", line: JSON.stringify({ id: parsed.id, type: "done" }) });
          }
        },
      };
    },
    reset: async () => null,
    choose: async () => null,
    requestAccess: async () => true,
    stopPrevious: async () => false,
  };
  const chat = createSession(transport, false);
  const kipivo = { ...defaultModel("kipivo"), connectionId: "conn-1", id: "m1", name: "m1" };
  await chat.switchSource(kipivo);
  await chat.sendMessage("hello", () => {}, { selection: selectModel(kipivo) }).finished;
  await assert.rejects(chat.switchSource(defaultModel("codex")), (e) => e === "STOP_FAILED");
  // Next send on the original kipivo source should launch a fresh provider, not reuse the failed one.
  await chat.sendMessage("again", () => {}, { selection: selectModel(kipivo) }).finished;
  assert.equal(starts, 2);
});
