import { describe, expect, it } from "vitest";
import {
  clearConversationPendingSend,
  createConversationDraftStore,
  getConversationDraft,
  resolveSendRequestId,
  setConversationDraft,
} from "../conversation-state";

describe("conversation-state (0.1.3 G6)", () => {
  it("isolates drafts per conversation when switching back and forth", () => {
    let store = createConversationDraftStore();
    store = setConversationDraft(store, "conv-a", "Draft for A");
    store = setConversationDraft(store, "conv-b", "Draft for B");

    expect(getConversationDraft(store, "conv-a")).toBe("Draft for A");
    expect(getConversationDraft(store, "conv-b")).toBe("Draft for B");
    expect(getConversationDraft(store, "conv-c")).toBe("");
  });

  it("keeps text typed while the previous send was being accepted", () => {
    const { nextStore } = resolveSendRequestId(
      createConversationDraftStore(),
      "a",
      "first",
      () => "req",
    );
    const changed = setConversationDraft(nextStore, "a", "new text");
    const accepted = clearConversationPendingSend(changed, "a");
    expect(getConversationDraft(accepted, "a")).toBe("new text");
    expect(accepted.pendingRequests["a"]).toBeUndefined();
  });

  it("reuses requestId for retries in the same conversation but issues distinct IDs for identical text in two conversations", () => {
    let counter = 0;
    const nextId = () => `req-${++counter}`;
    let store = createConversationDraftStore();

    const firstA = resolveSendRequestId(store, "conv-a", "Hello same text", nextId);
    store = firstA.nextStore;
    const retryA = resolveSendRequestId(store, "conv-a", "Hello same text", nextId);
    store = retryA.nextStore;
    expect(retryA.requestId).toBe(firstA.requestId);

    // Identical text in conv-b MUST produce a brand-new idempotency key.
    const firstB = resolveSendRequestId(store, "conv-b", "Hello same text", nextId);
    store = firstB.nextStore;
    expect(firstB.requestId).not.toBe(firstA.requestId);

    // Editing the content in conv-a issues a new requestId.
    const editedA = resolveSendRequestId(store, "conv-a", "Different text", nextId);
    expect(editedA.requestId).not.toBe(firstA.requestId);

    // Clearing conv-a leaves conv-b intact.
    store = clearConversationPendingSend(store, "conv-a");
    expect(getConversationDraft(store, "conv-a")).toBe("");
    const retryB = resolveSendRequestId(store, "conv-b", "Hello same text", nextId);
    expect(retryB.requestId).toBe(firstB.requestId);
  });
});
