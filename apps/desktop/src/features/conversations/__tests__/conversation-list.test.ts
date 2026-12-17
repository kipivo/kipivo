import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ChatQueryResult, RunEvent, Summary } from "../../../mygo.gen";
import { createMyGoConversationClient, type MyGoChatBindings } from "../../chat/bridge";
import { watchConversationList } from "../conversation-list";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(foreground?: string) {
  const target = new EventTarget();
  const accept = vi.fn();
  const failed = vi.fn();
  const off = vi.fn();
  const query = vi.fn<MyGoChatBindings["query"]>(async () => ({
    "conversation.list": { items: [] },
  }));
  let notify!: (event: RunEvent) => void;
  const gateway = createMyGoConversationClient({
    onRunEvent(listener) {
      notify = listener;
      return off;
    },
    query,
    invoke: vi.fn(),
    startRun: vi.fn(),
    bulkDeleteConversations: vi.fn(),
    readRunPage: vi.fn(),
  });
  const read = vi.spyOn(gateway, "listConversations");
  const subscription = watchConversationList(gateway, foreground, accept, failed, target);
  function emit(kind: RunEvent["kind"], runId = "run") {
    notify({ kind, runId, seq: 1, payload: "", createdAt: "" });
  }
  return { ...subscription, target, accept, failed, off, read, query, emit };
}

const thread: Summary = { id: "detached", title: "CLI", botId: "bot", lastActivityAt: "" };

test("an idle list sees detached work, approvals, terminal events and deletion without reading per token", async () => {
  const { accept, read, query, emit, stop } = setup();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith({ "conversation.list": { limit: 50 } });
  for (let i = 0; i < 100; i++) {
    emit("message.appended");
    emit("run.usage");
  }
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(1);
  query.mockResolvedValueOnce({
    "conversation.list": { items: [thread], nextCursor: "next", pendingFiles: 2 },
  });
  emit("run.started");
  emit("approval.required");
  emit("run.completed");
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(accept).toHaveBeenLastCalledWith({ items: [thread], nextCursor: "next", pendingFiles: 2 });
  // Empty run IDs signal a workspace reset even without a recognized event kind.
  emit("message.appended", "");
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(accept).toHaveBeenLastCalledWith(expect.objectContaining({ items: [] }));
  stop();
});

test("in-flight notifications coalesce into one trailing read, and local edits invalidate stale replies", async () => {
  const { accept, read, query, emit, target, invalidate, stop } = setup();
  const slow = Promise.withResolvers<ChatQueryResult>();
  query.mockReturnValueOnce(slow.promise);
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(1);
  invalidate();
  emit("run.started");
  emit("run.completed");
  target.dispatchEvent(new Event("focus"));
  target.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(1);
  slow.resolve({ "conversation.list": { items: [thread] } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(accept).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ items: [] }));
  stop();
});

test("a missed hint recovers on focus or reconnect, and a background failure retries once healthy", async () => {
  const { accept, failed, query, target, stop } = setup();
  query.mockRejectedValueOnce(new Error("offline"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(failed).toHaveBeenCalledTimes(1);
  target.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(accept).toHaveBeenCalledTimes(1);
  query.mockRejectedValueOnce(new Error("offline"));
  target.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(query).toHaveBeenCalledTimes(4);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(accept).toHaveBeenCalledTimes(2);
  stop();
});

test("only background runs keep the reconciliation timer alive", async () => {
  const { query, stop } = setup("foreground");
  query.mockResolvedValueOnce({
    "conversation.list": { items: [{ ...thread, activeStatus: "running" }] },
  });
  query.mockResolvedValueOnce({
    "conversation.list": { items: [{ ...thread, id: "foreground", activeStatus: "running" }] },
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(query).toHaveBeenCalledTimes(2);
  stop();
});

test("discarded and replaced workspaces unsubscribe and cannot commit late results", async () => {
  const discarded = setup();
  discarded.stop();
  const { read, emit, query, off, accept, failed, target, stop } = setup();
  const slow = Promise.withResolvers<ChatQueryResult>();
  query.mockReturnValueOnce(slow.promise);
  await vi.advanceTimersByTimeAsync(0);
  expect(discarded.query).not.toHaveBeenCalled();
  const signal = read.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  stop();
  expect(signal?.aborted).toBe(true);
  expect(off).toHaveBeenCalledTimes(1);
  slow.resolve({ "conversation.list": { items: [thread] } });
  emit("run.started");
  target.dispatchEvent(new Event("focus"));
  target.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(accept).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(1);
});
