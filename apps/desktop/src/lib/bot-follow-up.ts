import type { ChatModel } from "./bot-chat-model";

export type FollowUp = { text: string; after?: string };

export type FollowUpChange =
  | { type: "edit"; text: string }
  | { type: "queue"; requestId: string }
  | { type: "unqueue" };

// AgentComposer clears its editor after accepting a queue action. Keep the
// reviewed text until the user withdraws it or the matching request finishes.
export function changeFollowUp(current: FollowUp, change: FollowUpChange): FollowUp {
  switch (change.type) {
    case "edit":
      return current.after ? current : { text: change.text };
    case "queue":
      return current.after || !current.text.trim()
        ? current
        : { text: current.text, after: change.requestId };
    case "unqueue":
      return { text: current.text };
  }
}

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
