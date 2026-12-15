export interface PendingSendRequest {
  conversationId: string;
  intent: "send";
  content: string;
  requestId: string;
}

export interface ConversationDraftStore {
  drafts: Record<string, string>;
  pendingRequests: Record<string, PendingSendRequest>;
}

export function createConversationDraftStore(): ConversationDraftStore {
  return {
    drafts: {},
    pendingRequests: {},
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

/**
 * Returns a stable idempotency key for retrying the exact same send intent in the
 * same conversation, while guaranteeing two different conversations with identical
 * text always receive distinct clientRequestIds (0.1.3 G6).
 */
export function resolveSendRequestId(
  store: ConversationDraftStore,
  conversationId: string,
  trimmedContent: string,
  newId: () => string = () => crypto.randomUUID(),
): { requestId: string; nextStore: ConversationDraftStore } {
  const existing = store.pendingRequests[conversationId];
  if (
    existing &&
    existing.conversationId === conversationId &&
    existing.intent === "send" &&
    existing.content === trimmedContent
  ) {
    return { requestId: existing.requestId, nextStore: store };
  }
  const requestId = newId();
  return {
    requestId,
    nextStore: {
      ...store,
      pendingRequests: {
        ...store.pendingRequests,
        [conversationId]: {
          conversationId,
          intent: "send",
          content: trimmedContent,
          requestId,
        },
      },
    },
  };
}

export function clearConversationPendingSend(
  store: ConversationDraftStore,
  conversationId: string,
): ConversationDraftStore {
  const { [conversationId]: sent, ...restPending } = store.pendingRequests;
  const current = getConversationDraft(store, conversationId);
  return {
    drafts: {
      ...store.drafts,
      [conversationId]: sent && current.trim() !== sent.content ? current : "",
    },
    pendingRequests: restPending,
  };
}
