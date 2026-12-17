import { describe, expect, it } from "vitest";
import {
  matchesAcceptedDraft,
  createConversationDraftStore,
  getConversationDraft,
  setConversationDraft,
} from "../conversation-state";

import { prepareIntent } from "../intent";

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
    expect(matchesAcceptedDraft("new text", "first")).toBe(false);
    expect(matchesAcceptedDraft(" first ", "first")).toBe(true);
    expect(matchesAcceptedDraft(undefined, "first")).toBe(false);
  });

  it("reuses a send only for the same text in the same conversation", () => {
    const input = {
      conversationId: "conv-a",
      content: "Hello same text",
      intent: "send" as const,
      providerId: "p",
      modelId: "m",
      expectedRevision: 1,
    };
    const firstA = prepareIntent(undefined, input);
    const firstB = prepareIntent(firstA, { ...input, conversationId: "conv-b" });
    const editedA = prepareIntent(firstA, { ...input, content: "Different text" });
    expect(prepareIntent(firstA, input).clientRequestId).toBe(firstA.clientRequestId);
    expect(firstB.clientRequestId).not.toBe(firstA.clientRequestId);
    expect(editedA.clientRequestId).not.toBe(firstA.clientRequestId);
    expect(prepareIntent(firstB, { ...input, conversationId: "conv-b" })).toBe(firstB);
    const native = prepareIntent(undefined, { ...input, scheduleTimezone: "Asia/Tokyo" });
    expect(prepareIntent(native, input)).toBe(native);
    expect(prepareIntent(native, { ...input, scheduleTimezone: "UTC" })).toBe(native);
  });
});
