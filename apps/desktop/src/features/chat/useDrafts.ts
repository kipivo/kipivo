import { chatClient } from "./bridge";
import { useState } from "react";
import {
  createConversationDraftStore,
  setConversationDraft,
  createDraftQueue,
} from "./conversation-state";
import type { ConversationSelection } from "./conversation-selection";

export function useDrafts(selection: ConversationSelection) {
  const [store, setStore] = useState(createConversationDraftStore);
  const [queue] = useState(() =>
    createDraftQueue(
      selection,
      (id, text) =>
        setStore((prev) => {
          if (text !== null) return setConversationDraft(prev, id, text);
          const drafts = { ...prev.drafts };
          delete drafts[id];
          return { ...prev, drafts };
        }),
      (conversationId, content) => chatClient.invoke("draft.save", { conversationId, content }),
    ),
  );
  return { ...queue, drafts: store.drafts };
}
