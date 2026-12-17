import { chatClient } from "./bridge";
import { useRef, useState } from "react";
import {
  createConversationDraftStore,
  setConversationDraft,
  matchesAcceptedDraft,
} from "./conversation-state";

// Serialize writes with submit. The local database clears the accepted draft in the run transaction.
export function useDrafts(report: (message: string) => void) {
  const [store, setStore] = useState(createConversationDraftStore);
  const edits = useRef(new Map<string, string>());
  const unsaved = useRef(new Set<string>());
  const writes = useRef(Promise.resolve());
  function put(id: string, text: string) {
    edits.current.set(id, text);
    setStore((prev) => setConversationDraft(prev, id, text));
  }
  function change(id: string, text: string) {
    put(id, text);
    writes.current = writes.current
      .then(async () => {
        if (edits.current.get(id) !== text) return;
        await chatClient.invoke("draft.save", { conversationId: id, content: text });
        unsaved.current.delete(id);
      })
      .catch(() => {
        unsaved.current.add(id);
        report("草稿未保存到本机，请保留输入内容并重试。");
      });
  }
  function restore(id: string, text: string) {
    if (!edits.current.has(id)) put(id, text);
  }
  function accepted(id: string, submitted: string) {
    if (matchesAcceptedDraft(edits.current.get(id), submitted)) put(id, "");
  }
  // Schedule confirmation compares the exact persisted bytes. Never replay a
  // successful write: a second window may already have changed the draft.
  async function flushForSchedule(id: string, text: string) {
    await writes.current;
    if ((edits.current.get(id) ?? "") !== text) return false;
    if (unsaved.current.has(id)) {
      change(id, text);
      await writes.current;
    }
    return !unsaved.current.has(id) && (edits.current.get(id) ?? "") === text;
  }
  function scheduled(id: string, text: string) {
    if (edits.current.get(id) === text) put(id, "");
  }
  function remove(id: string) {
    edits.current.delete(id);
    unsaved.current.delete(id);
    setStore((prev) => {
      const next = { ...prev.drafts };
      delete next[id];
      return { ...prev, drafts: next };
    });
  }
  return {
    drafts: store.drafts,
    change,
    restore,
    accepted,
    scheduled,
    flushForSchedule,
    remove,
    flush: () => writes.current,
  };
}
