import type { ChatModel } from "./bot-chat-model";

export type FollowUp = { text: string; after?: string };

// Queue one explicit text-only follow-up. Pin the reviewed destination and
// folder IDs. Attachments, searches and smart routing are single-turn choices.
export function queuedQuestion(
  draft: FollowUp,
  finishedRequest: string,
  model: ChatModel,
  projectIds: string[],
  threadId: string,
) {
  if (draft.after !== finishedRequest || !draft.text.trim()) return;
  return {
    threadId,
    question: draft.text.trim(),
    modelProfile: model.name,
    modelRevision: model.modelRevision,
    projectIds: [...projectIds],
  };
}
