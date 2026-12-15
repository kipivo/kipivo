import { describe, expect, test, vi } from "vitest";
import type { Snapshot } from "../../../mygo.gen";
import {
  createMyGoConversationClient,
  isNotFoundError,
  normalizeSnapshot,
  type MyGoChatBindings,
} from "../bridge";

describe("desktop chat bridge adapter", () => {
  test("normalizeSnapshot flattens conversation metadata and defaults empty collections", () => {
    const raw: Snapshot = {
      conversation: {
        id: "conv_1",
        botId: "bot_default",
        title: "Offline chat",
        activeLeafMessageId: "m2",
        selectionRevision: 3,
        nextPosition: 3,
        lastActivityAt: "2026-12-15T12:00:00Z",
        createdAt: "2026-12-15T11:59:00Z",
      },
      selectedPath: [
        {
          id: "m1",
          conversationId: "conv_1",
          role: "user",
          position: 1,
          completionState: "complete",
          parts: [{ messageId: "m1", ordinal: 0, kind: "text", content: "hi" }],
          createdAt: "2026-12-15T11:59:10Z",
        },
      ],
      siblings: [{ messageId: "m1", siblingIds: ["m1"], index: 0 }],
      cursorSeq: 0,
    };

    const normalized = normalizeSnapshot(raw);
    expect(normalized.id).toBe("conv_1");
    expect(normalized.selectionRevision).toBe(3);
    expect(normalized.activeLeafMessageId).toBe("m2");
    expect(normalized.selectedPath).toHaveLength(1);
    expect(normalized.activeRun).toBeNull();
  });

  test("createMyGoConversationClient delegates CRUD operations through generated bindings", async () => {
    const bindings: MyGoChatBindings = {
      createConversation: vi.fn(async (input) => ({
        id: "conv_new",
        botId: input.botId ?? "bot_default",
        title: input.title ?? "",
        selectionRevision: 1,
        nextPosition: 1,
        lastActivityAt: "2026-12-15T12:00:00Z",
        createdAt: "2026-12-15T12:00:00Z",
      })),
      listConversations: vi.fn(async () => ({
        items: [
          {
            id: "conv_new",
            botId: "bot_default",
            title: "Hello",
            lastActivityAt: "2026-12-15T12:00:00Z",
          },
        ],
      })),
      getConversation: vi.fn(async (id) => ({
        conversation: {
          id,
          botId: "bot_default",
          title: "Hello",
          selectionRevision: 1,
          nextPosition: 1,
          lastActivityAt: "2026-12-15T12:00:00Z",
          createdAt: "2026-12-15T12:00:00Z",
        },
        selectedPath: [],
        siblings: [],
        cursorSeq: 0,
      })),
      selectBranch: vi.fn(async (input) => ({
        conversation: {
          id: input.conversationId,
          botId: "bot_default",
          title: "Hello",
          activeLeafMessageId: input.targetMessageId,
          selectionRevision: input.expectedRevision + 1,
          nextPosition: 2,
          lastActivityAt: "2026-12-15T12:00:00Z",
          createdAt: "2026-12-15T12:00:00Z",
        },
        selectedPath: [],
        siblings: [],
        cursorSeq: 0,
      })),
      saveLocalAnswerEdit: vi.fn(async (input) => ({
        conversation: {
          id: input.conversationId,
          botId: "bot_default",
          title: "Hello",
          selectionRevision: 1,
          nextPosition: 2,
          lastActivityAt: "2026-12-15T12:00:00Z",
          createdAt: "2026-12-15T12:00:00Z",
        },
        selectedPath: [],
        siblings: [],
        cursorSeq: 0,
      })),
      deleteConversation: vi.fn(async () => {}),
      startRun: vi.fn(async () => "run_1"),
      listRunEvents: vi.fn(async () => [
        {
          runId: "run_1",
          seq: 2,
          kind: "message.appended" as const,
          payload: "",
          createdAt: "2026-12-15T12:00:01Z",
        },
      ]),
      cancelRun: vi.fn(async () => "cancelled" as const),
      onRunEvent: (listener) => {
        listener({
          runId: "other_run",
          seq: 1,
          kind: "message.appended",
          payload: "",
          createdAt: "2026-12-15T12:00:01Z",
        });
        listener({
          runId: "run_1",
          seq: 3,
          kind: "run.completed",
          payload: "",
          createdAt: "2026-12-15T12:00:02Z",
        });
        return () => {};
      },
    };

    const client = createMyGoConversationClient(bindings);
    const created = await client.createConversation({ title: "Hello" });
    expect(created.id).toBe("conv_new");

    const listed = await client.listConversations({ limit: 20 });
    expect(listed.items).toHaveLength(1);

    const snap = await client.getConversation("conv_new");
    expect(snap.id).toBe("conv_new");

    const runId = await client.startRun({
      clientRequestId: "req_1",
      conversationId: "conv_new",
      expectedRevision: 1,
      intent: "send",
      content: "Hello",
      providerId: "fixture",
      modelId: "fixture-text",
    });
    expect(runId).toBe("run_1");

    const events = await client.listRunEvents("run_1", 1);
    expect(events).toHaveLength(1);
    expect(events[0]?.seq).toBe(2);

    const status = await client.cancelRun("run_1");
    expect(status).toBe("cancelled");

    const received: number[] = [];
    const unsubscribe = client.subscribeRunEvents("run_1", (ev) => received.push(ev.seq));
    expect(received).toEqual([3]);
    unsubscribe();

    const switched = await client.selectBranch({
      conversationId: "conv_new",
      targetMessageId: "m2",
      mode: "restore_subtree",
      expectedRevision: 1,
    });
    expect(switched.selectionRevision).toBe(2);

    await client.deleteConversation("conv_new");
    expect(bindings.deleteConversation).toHaveBeenCalledWith("conv_new");

    const renameBinding = vi.fn(async (input) => ({
      id: input.conversationId,
      botId: "bot_default",
      title: input.title,
      pinnedAt: "2026-12-15T12:05:00Z",
      selectionRevision: 1,
      nextPosition: 1,
      lastActivityAt: "2026-12-15T12:00:00Z",
      createdAt: "2026-12-15T12:00:00Z",
    }));
    const pinBinding = vi.fn(async (input) => ({
      id: input.conversationId,
      botId: "bot_default",
      title: "Renamed",
      pinnedAt: input.pinned ? "2026-12-15T12:05:00Z" : undefined,
      selectionRevision: 1,
      nextPosition: 1,
      lastActivityAt: "2026-12-15T12:00:00Z",
      createdAt: "2026-12-15T12:00:00Z",
    }));
    const bulkDeleteBinding = vi.fn(async (input) => ({
      deletedIds: input.conversationIds.slice(0, 1),
      skippedActiveIds: input.conversationIds.slice(1),
    }));
    const extendedClient = createMyGoConversationClient({
      ...bindings,
      renameConversation: renameBinding,
      setConversationPinned: pinBinding,
      bulkDeleteConversations: bulkDeleteBinding,
    });

    const renamed = await extendedClient.renameConversation?.({
      conversationId: "conv_new",
      title: "Renamed",
    });
    expect(renamed?.title).toBe("Renamed");
    expect(renamed?.pinnedAt).toBe("2026-12-15T12:05:00Z");

    const unpinned = await extendedClient.setConversationPinned?.({
      conversationId: "conv_new",
      pinned: false,
    });
    expect(unpinned?.pinnedAt).toBeNull();

    const bulkResult = await extendedClient.bulkDeleteConversations?.({
      conversationIds: ["conv_1", "conv_2"],
    });
    expect(bulkResult).toEqual({ deletedIds: ["conv_1"], skippedActiveIds: ["conv_2"] });
  });

  test("isNotFoundError recognizes missing or deleted conversation errors", () => {
    expect(isNotFoundError(new Error("STORAGE_UNAVAILABLE: chat.conversation_not_found"))).toBe(
      true,
    );
    expect(isNotFoundError(new Error("STORAGE_UNAVAILABLE: storage.writer_locked"))).toBe(false);
  });
});
