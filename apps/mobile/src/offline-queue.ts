export type Draft = {
  title: string;
  text: string;
  taskId?: string;
  runId?: string;
};
export type DraftQueue = Record<string, Draft>;

export function putDraft(queue: DraftQueue, key: string, draft: Draft): DraftQueue {
  const next = { ...queue };
  delete next[key];
  if (draft.title.trim() || draft.text.trim() || draft.taskId) next[key] = draft;
  return Object.fromEntries(Object.entries(next).slice(-24));
}

export function finishDraft(queue: DraftQueue, key: string, submitted: Draft): DraftQueue {
  const saved = queue[key];
  if (
    !saved ||
    saved.title !== submitted.title ||
    saved.text !== submitted.text ||
    saved.taskId !== submitted.taskId ||
    saved.runId !== submitted.runId
  )
    return queue;
  const next = { ...queue };
  delete next[key];
  return next;
}
