export type BotDestination = {
  assistantEventId?: string;
  goalId?: string;
  followRun?: string;
  tab?: "assistant" | "jobs" | "plans" | "automations" | "folders" | "usage";
  id: string;
  workspaceId: string;
  botId: string;
  projectId?: string;
  threadId?: string;
  runId?: string;
};

export type TaskProposal = { turnId: string; prompt: string; projectId: string };
