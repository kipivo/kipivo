import { expect, test, vi } from "vitest";
import { createConversationSelection, reconcileSnapshot } from "../conversation-selection";
import { createRunSubmissions } from "../run-submission";
import type { ConversationSnapshot, StartRunInput } from "../types";
import { createDraftQueue } from "../conversation-state";

function snapshot(id: string, selectionRevision = 1): ConversationSnapshot {
  return {
    id,
    botId: id,
    title: id,
    selectedPath: [],
    siblings: [],
    selectionRevision,
    cursorSeq: 0,
  };
}

function setup(save = vi.fn(async (_id: string, _text: string) => {})) {
  const ui = {
    selected: null as ConversationSnapshot | null,
    busy: false,
    error: null as string | null,
  };
  const selection = createConversationSelection(
    (busy) => {
      ui.busy = busy;
    },
    (error) => {
      ui.error = error;
    },
    (value) => {
      ui.selected = typeof value === "function" ? value(ui.selected) : value;
    },
  );
  const unmount = selection.mount();
  selection.select(snapshot("a"));
  const text = new Map<string, string | null>();
  const drafts = createDraftQueue(selection, (id, value) => text.set(id, value), save);
  drafts.restore("a", "draft");
  drafts.restore("b", "draft");
  const submissions = createRunSubmissions();
  const reset = vi.fn();
  const gateway = {
    startRun: vi.fn(async (_request: StartRunInput) => "run"),
    acceptedRun: vi.fn(async (_id: string, _request: string) => ""),
    getConversation: vi.fn(async (id: string) => snapshot(id, 2)),
  };
  const send = (id: string) =>
    submissions.submit(
      gateway,
      selection,
      drafts,
      {
        clientRequestId: "send-" + id,
        conversationId: id,
        intent: "send",
        content: "draft",
        expectedRevision: 1,
        modelId: "fixture",
        providerId: "fixture",
      },
      reset,
    );
  return { selection, ui, unmount, drafts, text, gateway, send, reset, submissions };
}

test("a superseded open cannot complete, report an error or release the new busy state", async () => {
  const { selection, ui } = setup();
  const first = Promise.withResolvers<ConversationSnapshot>();
  const second = Promise.withResolvers<ConversationSnapshot>();
  const open = (read: Promise<ConversationSnapshot>) =>
    selection.navigate("failed", async (view) => {
      const value = await read;
      if (view.current()) selection.select(value);
    });
  const stale = open(first.promise);
  const latest = open(second.promise);
  first.reject(new Error("offline"));
  await stale;
  expect(ui.busy).toBe(true);
  expect(ui.error).toBeNull();
  second.resolve(snapshot("b"));
  await latest;
  expect(ui.selected?.id).toBe("b");
  expect(ui.busy).toBe(false);
});

test("a failed navigation preserves pending work on the still-visible conversation", async () => {
  const { selection, ui } = setup();
  const result = Promise.withResolvers<ConversationSnapshot>();
  const pending = selection.run("failed", async (view) => view.apply(await result.promise));
  await selection.navigate("open failed", async () => {
    throw Error("offline");
  });
  expect(ui.busy).toBe(true);
  expect(ui.error).toBe("open failed");
  result.resolve(snapshot("a", 4));
  await pending;
  expect(ui.selected).toEqual(snapshot("a", 4));
  expect(ui.busy).toBe(false);
});

test("deleting the current thread cannot cancel an open for another thread", async () => {
  const { selection, ui } = setup();
  const result = Promise.withResolvers<ConversationSnapshot>();
  const pending = selection.navigate("failed", async (view) => {
    const value = await result.promise;
    if (view.current()) selection.select(value);
  });
  selection.select(null, true);
  expect(ui.busy).toBe(true);
  result.resolve(snapshot("b"));
  await pending;
  expect(ui.selected).toEqual(snapshot("b"));
  expect(ui.busy).toBe(false);
});

test("a late command cannot own the same thread after leaving and reopening it", async () => {
  const { selection, ui } = setup();
  const result = Promise.withResolvers<ConversationSnapshot>();
  const stale = selection.run("failed", async (view) => {
    view.apply(await result.promise);
    view.report("old error");
  });
  selection.select(null);
  expect(ui.busy).toBe(false);
  selection.select(snapshot("b"));
  selection.select(snapshot("a", 3));
  const latest = Promise.withResolvers<void>();
  const pending = selection.run("failed", () => latest.promise);
  result.resolve(snapshot("a", 9));
  await stale;
  expect(ui.selected).toEqual(snapshot("a", 3));
  expect(ui.error).toBeNull();
  expect(ui.busy).toBe(true);
  latest.resolve();
  await pending;
  expect(ui.busy).toBe(false);
});

test("commands on the same selection release only their own busy state", async () => {
  const { selection, ui } = setup();
  const first = Promise.withResolvers<void>();
  const pending = selection.run("failed", () => first.promise);
  await selection.run("failed", async () => {});
  expect(ui.busy).toBe(true);
  first.resolve();
  await pending;
  expect(ui.busy).toBe(false);
});

test("snapshot reconciliation orders revisions and same-run cursors, including a terminal reset", () => {
  const active: ConversationSnapshot = {
    ...snapshot("a", 3),
    cursorSeq: 8,
    activeRun: {
      id: "run",
      conversationId: "a",
      status: "running",
      lastSeq: 8,
      inputMessageId: "msg",
      modelId: "model",
      providerId: "provider",
    },
  };
  const terminal = snapshot("a", 3);
  expect(reconcileSnapshot(active, snapshot("b", 4))).toBe(active);
  expect(reconcileSnapshot(active, snapshot("a", 2))).toBe(active);
  expect(reconcileSnapshot(active, { ...active, cursorSeq: 4 })).toBe(active);
  expect(reconcileSnapshot(active, terminal, "other-run")).toBe(active);
  expect(reconcileSnapshot(active, terminal, "run")).toBe(terminal);
  expect(reconcileSnapshot(terminal, active, "run")).toBe(terminal);
  expect(reconcileSnapshot(null, active)).toBeNull();
});

test("a lost acknowledgement follows the original request and draft after navigation", async () => {
  const { selection, ui, text, gateway, send, reset, submissions } = setup();
  const receipt = Promise.withResolvers<string>();
  const reading = Promise.withResolvers<void>();
  gateway.startRun.mockRejectedValueOnce(new Error("offline"));
  gateway.acceptedRun.mockImplementationOnce(() => {
    reading.resolve();
    return receipt.promise;
  });
  const submitted = send("a");
  await reading.promise;
  expect(await send("a")).toBe(false);
  selection.select(snapshot("b"));
  receipt.resolve("accepted");
  expect(await submitted).toBe(true);
  expect(gateway.startRun).toHaveBeenCalledTimes(1);
  expect(gateway.acceptedRun).toHaveBeenCalledWith("a", "send-a");
  expect(gateway.getConversation).not.toHaveBeenCalled();
  expect(submissions.previous("a")).toBeUndefined();
  expect(ui.selected?.id).toBe("b");
  expect(text.get("a")).toBe("");
  expect(text.get("b")).toBe("draft");
  expect(reset).not.toHaveBeenCalled();
});

for (const accepted of [false, true]) {
  test(
    "late refresh after " + (accepted ? "acceptance" : "failure") + " preserves the new thread",
    async () => {
      const { selection, ui, text, gateway, send, submissions } = setup();
      const result = Promise.withResolvers<ConversationSnapshot>();
      const reading = Promise.withResolvers<void>();
      if (!accepted) gateway.startRun.mockRejectedValueOnce(new Error("offline"));
      gateway.getConversation.mockImplementationOnce(() => {
        reading.resolve();
        return result.promise;
      });
      const submitted = send("a");
      await reading.promise;
      selection.select(snapshot("b"));
      expect(await send("b")).toBe(true);
      expect(gateway.startRun).toHaveBeenCalledTimes(2);
      result.resolve(snapshot("a", 3));
      expect(await submitted).toBe(accepted);
      expect(ui.selected).toEqual(snapshot("b", 2));
      expect(ui.error).toBeNull();
      expect(text.get("b")).toBe("");
      expect(text.get("a")).toBe(accepted ? "" : "draft");
      expect(submissions.previous("a")?.clientRequestId).toBe(accepted ? undefined : "send-a");
    },
  );
}

test("an acceptance cannot clear an identically retyped draft", async () => {
  const save = vi.fn(async (_id: string, _text: string) => {});
  const { drafts, text, gateway, send } = setup(save);
  const receipt = Promise.withResolvers<string>();
  gateway.startRun.mockReturnValueOnce(receipt.promise);
  const submitted = send("a");
  drafts.change("a", "different");
  drafts.change("a", "draft");
  await Promise.resolve();
  expect(save).not.toHaveBeenCalled();
  receipt.resolve("run");
  expect(await submitted).toBe(true);
  await drafts.flush("a");
  expect(save).toHaveBeenCalledExactlyOnceWith("a", "draft");
  expect(text.get("a")).toBe("draft");
});

test("an accepted command stays accepted when the following snapshot fails", async () => {
  const { ui, gateway, send, submissions } = setup();
  gateway.getConversation.mockRejectedValueOnce(new Error("offline"));
  expect(await send("a")).toBe(true);
  expect(gateway.getConversation).toHaveBeenCalledTimes(1);
  expect(gateway.acceptedRun).not.toHaveBeenCalled();
  expect(submissions.previous("a")).toBeUndefined();
  expect(ui.error).toContain("已接收");
});

test("a command conflict must never be resolved by another receipt", async () => {
  const { gateway, send, text, submissions } = setup();
  gateway.startRun.mockRejectedValueOnce(new Error("REQUEST_CONFLICT"));
  expect(await send("a")).toBe(false);
  expect(gateway.acceptedRun).not.toHaveBeenCalled();
  expect(submissions.previous("a")).toBeUndefined();
  expect(text.get("a")).toBe("draft");
});

test("a blocked write does not hold up another conversation or dispatch after unmount", async () => {
  const blocked = Promise.withResolvers<void>();
  const save = vi.fn(async (id: string, _text: string) => {
    if (id === "a") await blocked.promise;
  });
  const { drafts, selection, gateway, send, unmount } = setup(save);
  drafts.change("a", "draft");
  const pending = send("a");
  selection.select(snapshot("b"));
  drafts.change("b", "draft");
  expect(await send("b")).toBe(true);
  drafts.change("a", "queued");
  unmount();
  blocked.resolve();
  await drafts.flush("a");
  expect(await pending).toBe(false);
  expect(save.mock.calls).toEqual([
    ["a", "draft"],
    ["b", "draft"],
  ]);
  expect(gateway.startRun).toHaveBeenCalledTimes(1);
  expect(gateway.startRun.mock.calls[0]?.[0].conversationId).toBe("b");
});

test("schedule confirmation retries only unsaved edits and rejects an in-flight replacement", async () => {
  const save = vi.fn(async (_id: string, _text: string) => {});
  const { drafts } = setup(save);
  save.mockRejectedValueOnce(new Error("offline"));
  drafts.change("a", "text");
  expect(await drafts.flushForSchedule("a", "text")).toBe(true);
  expect(await drafts.flushForSchedule("a", "text")).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
  drafts.change("a", "text");
  const flushing = drafts.flushForSchedule("a", "text");
  drafts.change("a", "changed");
  drafts.change("a", "text");
  expect(await flushing).toBe(false);
});

test("a rejected command releases queued edits without clearing the replacement", async () => {
  const save = vi.fn(async (_id: string, _text: string) => {});
  const { drafts, gateway, send, text } = setup(save);
  const admission = Promise.withResolvers<string>();
  gateway.startRun.mockReturnValueOnce(admission.promise);
  const pending = send("a");
  drafts.change("a", "updated");
  admission.reject(new Error("REQUEST_CONFLICT"));
  expect(await pending).toBe(false);
  await drafts.flush("a");
  expect(save).toHaveBeenCalledExactlyOnceWith("a", "updated");
  expect(text.get("a")).toBe("updated");
});
