import type { ConversationSelection } from "./conversation-selection";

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

// Keep the write chain and the last edit per conversation. A late receipt
// can only clear the very edit it submitted, even after editing A → B → A.
export function createDraftQueue(
  selection: ConversationSelection,
  update: (id: string, text: string | null) => void,
  save: (id: string, text: string) => Promise<unknown>,
) {
  const edits = new Map<string, { text: string; unsaved?: boolean }>();
  const writes = new Map<string, Promise<void>>();
  function put(id: string, text: string) {
    const edit = { text, unsaved: false };
    edits.set(id, edit);
    update(id, text);
    return edit;
  }
  function enqueue(id: string, command: () => Promise<void>) {
    const result = (writes.get(id) ?? Promise.resolve()).then(command);
    // Failed admissions still release the next write. The caller gets the
    // original result, including the rejection needed to reconcile its ID.
    const release = () => {
      if (writes.get(id) === tail) writes.delete(id);
    };
    const tail = result.then(release, release);
    writes.set(id, tail);
    return result;
  }
  function change(id: string, text: string) {
    const edit = put(id, text);
    const view = selection.watch();
    void enqueue(id, async () => {
      if (!selection.live() || edits.get(id) !== edit) return;
      try {
        await save(id, text);
      } catch {
        if (edits.get(id) !== edit) return;
        edit.unsaved = true;
        view.report("草稿未保存到本机，请保留输入内容并重试。");
      }
    });
  }
  function restore(id: string, text: string) {
    if (!edits.has(id)) put(id, text);
  }
  // Go clears matching text in its admission transaction. Serialize the next
  // write behind that transaction so retyping identical text survives restart.
  function admit(id: string, submitted: string | undefined, send: () => Promise<void>) {
    const edit = edits.get(id);
    return enqueue(id, async () => {
      if (!selection.live()) return;
      await send();
      if (
        selection.live() &&
        submitted !== undefined &&
        edit &&
        edits.get(id) === edit &&
        matchesAcceptedDraft(edit.text, submitted)
      )
        put(id, "");
    });
  }
  // Schedule confirmation compares the exact persisted bytes. Never replay a
  // successful write: a second window may already have changed the draft.
  async function flushForSchedule(id: string, text: string) {
    const edit = edits.get(id);
    await writes.get(id);
    if (!selection.live() || edits.get(id) !== edit || (edit?.text ?? "") !== text) return false;
    if (!edit?.unsaved) return true;
    change(id, text);
    const retried = edits.get(id);
    await writes.get(id);
    return selection.live() && edits.get(id) === retried && !retried?.unsaved;
  }
  function scheduled(id: string, text: string) {
    if (edits.get(id)?.text === text) put(id, "");
  }
  function remove(id: string) {
    edits.delete(id);
    update(id, null);
  }
  return {
    change,
    restore,
    admit,
    scheduled,
    flushForSchedule,
    remove,
    flush: (id: string) => writes.get(id),
  };
}
