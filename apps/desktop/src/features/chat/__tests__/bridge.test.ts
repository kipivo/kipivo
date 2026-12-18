import { describe, expect, expectTypeOf, test, vi } from "vitest";
import { taskClient } from "../../tasks/bridge";
import type { Snapshot, TaskHistory, TaskPlan } from "../../../mygo.gen";
import {
  chatClient,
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
    const conversation = {
      id: "conv_new",
      botId: "bot_default",
      title: "Hello",
      selectionRevision: 1,
      nextPosition: 1,
      lastActivityAt: "2026-12-15T12:00:00Z",
      createdAt: "2026-12-15T12:00:00Z",
    };
    const snapshot: Snapshot = { conversation, selectedPath: [], siblings: [], cursorSeq: 0 };
    const bindings: MyGoChatBindings = {
      query: vi.fn<MyGoChatBindings["query"]>(async (q) => {
        if (q["conversation.list"]) return { "conversation.list": { items: [conversation] } };
        if (q["run.receipt"]) return { "run.receipt": "" };
        const get = q["conversation.get"];
        if (!get) throw new Error("unexpected query");
        return {
          "conversation.get": {
            ...snapshot,
            composer: get.withComposer ? { draft: "saved", attachments: [] } : undefined,
          },
        };
      }),
      invoke: vi.fn<MyGoChatBindings["invoke"]>(async (cmd) => {
        if (cmd["conversation.create"])
          return {
            "conversation.create": { ...snapshot, composer: { draft: "", attachments: [] } },
          };
        if (cmd["run.cancel"]) return { "run.cancel": "cancelled" };
        const select = cmd["branch.select"];
        if (select)
          return {
            "branch.select": {
              ...snapshot,
              conversation: {
                ...conversation,
                activeLeafMessageId: select.targetMessageId,
                selectionRevision: select.expectedRevision + 1,
              },
            },
          };
        const input = cmd["conversation.update"];
        if (!input) throw new Error("unexpected command");
        return {
          "conversation.update": {
            ...conversation,
            title: input.title ?? "Renamed",
            pinnedAt: input.pinned === false ? undefined : "2026-12-15T12:05:00Z",
          },
        };
      }),
      bulkDeleteConversations: vi.fn(async (input) => ({
        deletedIds: input.conversationIds.slice(0, 1),
        skippedActiveIds: input.conversationIds.slice(1),
      })),
      startRun: vi.fn(async () => "run_1"),
      readRunPage: vi.fn(async () => ({
        lastSeq: 2,
        selectionRevision: 1,
        status: "running" as const,
        reset: false,
        events: [
          {
            runId: "run_1",
            seq: 2,
            kind: "message.appended" as const,
            payload: "",
            createdAt: "2026-12-15T12:00:01Z",
          },
        ],
      })),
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
    expect(created.snapshot.id).toBe("conv_new");
    expect(created.summary.id).toBe(created.snapshot.id);
    expect(created.composer.draft).toBe("");
    expect(bindings.query).not.toHaveBeenCalled();
    expect(bindings.invoke).toHaveBeenCalledWith({ "conversation.create": { title: "Hello" } });
    const opened = await client.openConversation("conv_new");
    expect(opened.composer.draft).toBe("saved");
    expect(bindings.query).toHaveBeenCalledWith({
      "conversation.get": { conversationId: "conv_new", withComposer: true },
    });

    const listed = await client.listConversations({ limit: 20 });
    expect(listed.items).toHaveLength(1);

    const snap = await client.getConversation("conv_new");
    expect(snap.id).toBe("conv_new");
    expect(bindings.query).toHaveBeenLastCalledWith({
      "conversation.get": { conversationId: "conv_new", withComposer: false },
    });
    expect(await client.acceptedRun?.("conv_new", "request")).toBe("");
    expect(bindings.query).toHaveBeenLastCalledWith({
      "run.receipt": { conversationId: "conv_new", clientRequestId: "request" },
    });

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

    const { events } = await client.readRunPage("run_1", 1);
    expect(events).toHaveLength(1);
    expect(events[0]?.seq).toBe(2);

    const status = await client.cancelRun("run_1");
    expect(status).toBe("cancelled");
    expect(bindings.invoke).toHaveBeenCalledWith({ "run.cancel": { runId: "run_1" } });

    for (const invalid of [
      {},
      { "branch.cancel": true },
      { "run.cancel": "cancelled" as const, "branch.cancel": true },
    ]) {
      vi.mocked(bindings.invoke).mockResolvedValueOnce(invalid);
      await expect(client.cancelRun("run_1")).rejects.toThrow("Invalid bridge response");
    }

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

    const one = await client.bulkDeleteConversations({ conversationIds: ["conv_new"] });
    expect(one.deletedIds).toEqual(["conv_new"]);

    const renamed = await client.updateConversation({
      conversationId: "conv_new",
      title: "Renamed",
    });
    expect(renamed?.title).toBe("Renamed");
    expect(renamed?.pinnedAt).toBe("2026-12-15T12:05:00Z");

    const unpinned = await client.updateConversation({
      conversationId: "conv_new",
      pinned: false,
    });
    expect(unpinned?.pinnedAt).toBeNull();

    const bulkResult = await client.bulkDeleteConversations({
      conversationIds: ["conv_1", "conv_2"],
    });
    expect(bulkResult).toEqual({ deletedIds: ["conv_1"], skippedActiveIds: ["conv_2"] });
  });

  test("operation keys determine their domain, required payload and result", () => {
    expectTypeOf<Parameters<typeof taskClient.query>[0]>().toEqualTypeOf<
      "state" | "plans" | "history" | "workspace" | "inspect" | "trace" | "compare" | "artifact"
    >();
    expectTypeOf<Parameters<typeof taskClient.invoke>[0]>().toEqualTypeOf<
      "plan.save" | "plan.suggest" | "memory.review" | "proposal.dismiss" | "cancel"
    >();
    expectTypeOf(taskClient.query<"history">).returns.resolves.toEqualTypeOf<TaskHistory>();
    expectTypeOf(taskClient.query<"plans">).returns.resolves.toEqualTypeOf<(TaskPlan | null)[]>();
    expectTypeOf(taskClient.invoke<"cancel">)
      .parameter(1)
      .toEqualTypeOf<{
        conversationId: string;
        taskId: string;
        runId: string;
      }>();
    expectTypeOf(chatClient.invoke<"run.cancel">)
      .parameter(1)
      .toEqualTypeOf<{ runId: string }>();
    expectTypeOf(chatClient.invoke<"branch.cancel">)
      .parameter(1)
      .toEqualTypeOf<{ runId: string; callId: string }>();
    expectTypeOf(chatClient.invoke<"draft.save">)
      .parameter(1)
      .toHaveProperty("content")
      .toBeString();
    expectTypeOf(chatClient.invoke<"answer.edit">)
      .parameter(1)
      .toHaveProperty("content")
      .toEqualTypeOf<string | null>();
  });

  test("isNotFoundError recognizes missing or deleted conversation errors", () => {
    expect(isNotFoundError(new Error("STORAGE_UNAVAILABLE: chat.conversation_not_found"))).toBe(
      true,
    );
    expect(isNotFoundError(new Error("STORAGE_UNAVAILABLE: storage.writer_locked"))).toBe(false);
  });
});
