export interface ConversationDraftStore {
  drafts: Record<string, string>;
}

export function createConversationDraftStore(): ConversationDraftStore {
  return {
    drafts: {},
  };
}

export function setConversationDraft(
  store: ConversationDraftStore,
  conversationId: string,
  draft: string,
): ConversationDraftStore {
  return {
    ...store,
    drafts: {
      ...store.drafts,
      [conversationId]: draft,
    },
  };
}

export function getConversationDraft(
  store: ConversationDraftStore,
  conversationId: string | null | undefined,
): string {
  if (!conversationId) return "";
  return store.drafts[conversationId] ?? "";
}

export function matchesAcceptedDraft(current: string | undefined, submitted: string) {
  return current !== undefined && current.trim() === submitted.trim();
}
