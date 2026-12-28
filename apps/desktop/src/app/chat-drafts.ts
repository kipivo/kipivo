import { useLayoutEffect, type RefObject } from "react";
import type { Chat, FileReference, PromptLimits, State } from "../bindings.gen.js";
import { projectPrefix, useProjectWork } from "./project-work.js";

export type Comment = { ref: FileReference; note: string };
export type ChatDraft = {
  text: string;
  start: number;
  end: number;
  references: FileReference[];
  costs?: Record<string, number>;
  comments: Comment[];
};
export const blankDraft: ChatDraft = { text: "", start: 0, end: 0, references: [], comments: [] };
export function draftKey(
  s: Pick<State, "projectId" | "account" | "active">,
  chat: Chat = s.active,
) {
  return projectPrefix(s.account.epoch, s.projectId) + JSON.stringify(chat.threadId || chat.id);
}
export function hasDraft(d: ChatDraft | undefined) {
  return !!(d && (d.text || d.references.length || d.comments.length));
}
export function referenceKey(r: FileReference) {
  return JSON.stringify([r.taskId, r.path, r.side, r.start, r.end, r.header, r.version]);
}
export function mergeReferences(a: FileReference[], b: FileReference[]) {
  return [...new Map([...a, ...b].map((r) => [referenceKey(r), r])).values()];
}
export function remainingPrompt(
  limits: PromptLimits,
  draft: Pick<ChatDraft, "text" | "references" | "costs">,
  patch: boolean,
) {
  const extras = draft.references.length
    ? limits.header +
      draft.references.reduce((n, ref) => n + (draft.costs?.[referenceKey(ref)] ?? limits.total), 0)
    : 0;
  // The composer trims before sending. Count Unicode code points, including
  // the Go host's additional TrimSpace handling of the next-line character.
  const text = Array.from(draft.text.trim());
  let start = 0;
  let end = text.length;
  while (start < end && /\p{White_Space}/u.test(text[start]!)) start++;
  while (end > start && /\p{White_Space}/u.test(text[end - 1]!)) end--;
  return limits.total - (patch ? limits.patch : 0) - extras - (end - start);
}
export function insertPrompt(d: ChatDraft, text: string, append: boolean): ChatDraft {
  const next = append && d.text ? d.text + "\n" + text : text;
  return {
    ...(append ? d : blankDraft),
    comments: d.comments,
    text: next,
    start: next.length,
    end: next.length,
  };
}
export function referenceLabel(r: FileReference) {
  const lines = r.start ? ":" + r.start + (r.end !== r.start ? "–" + r.end : "") : "";
  return r.path + lines;
}
export function mentionAt(text: string, caret: number) {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(text.slice(0, caret));
  return match ? { query: match[1]!, start: caret - match[1]!.length - 1, end: caret } : undefined;
}
export function moveDraft(records: Map<string, ChatDraft>, oldKey: string, newKey: string) {
  const original = records.get(oldKey);
  if (!original || oldKey === newKey) return records;
  const result = new Map(records);
  result.delete(oldKey);
  result.set(newKey, original);
  return result;
}

// Empty chats are intentionally removed by the host. Preserve an unsubmitted
// draft as a separate recoverable entry until it is resumed or discarded.
export function useChatDrafts(s: State | undefined, input: RefObject<HTMLTextAreaElement | null>) {
  const { records, setRecords, prefix, usage } = useProjectWork<ChatDraft>(
    s,
    ({ text, ...metadata }) => text.length + JSON.stringify(metadata).length,
  );
  const key = s ? draftKey(s) : "";
  const current = records.get(key) ?? blankDraft;
  const known = new Set(s?.chats.map((chat) => draftKey(s, chat)));
  const local = [...records].filter(([k]) => !!prefix && k.startsWith(prefix));
  const detached = local.filter(([k]) => !known.has(k));
  const unsent = local.some(([, d]) => hasDraft(d));
  const discard = (id: string) =>
    setRecords((old) => {
      const result = new Map(old);
      result.delete(id);
      return result;
    });
  const update = (fn: (d: ChatDraft) => ChatDraft) =>
    setRecords((old) => {
      const value = fn(old.get(key) ?? blankDraft);
      const next = new Map(old);
      if (hasDraft(value)) next.set(key, value);
      else next.delete(key);
      return next;
    });
  function setText(text: string, start = text.length, end = start) {
    update((d) => ({ ...d, text, start, end }));
  }
  const move = (oldKey: string, next: State) =>
    setRecords((old) => moveDraft(old, oldKey, draftKey(next)));
  useLayoutEffect(() => {
    if (input.current) input.current.setSelectionRange(current.start, current.end);
  }, [key, input]);
  return {
    key,
    current,
    update,
    setText,
    move,
    discard,
    detached,
    unsent,
    has: (chat: Chat) => !!s && hasDraft(records.get(draftKey(s, chat))),
    usage,
    rememberCaret: () => {
      const el = input.current;
      if (!el || el.value !== current.text) return;
      const start = el.selectionStart,
        end = el.selectionEnd;
      if (start !== current.start || end !== current.end) update((d) => ({ ...d, start, end }));
    },
    select: (start: number, end: number) => {
      if (start !== current.start || end !== current.end) update((d) => ({ ...d, start, end }));
    },
  };
}
