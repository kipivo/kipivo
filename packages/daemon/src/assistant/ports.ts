import type { BotAnswerPort, ModelProviderProfile } from "@kipivo/core";
import type { Bot, BotJob, BotJobInput, BotTurn } from "@kipivo/protocol/domain";

export interface UsageMeterStats {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface AssistantStudioPort {
  bot(input: { workspaceId: string; botId: string }): Bot;
  start(
    bot: Bot,
    profile: ModelProviderProfile,
    input: { projectId: string | null; kind: "chat" | "run"; chars: number },
  ): (stats?: UsageMeterStats, outputChars?: number) => void;
}

export interface AssistantJobsPort {
  validateWorkflow(input: BotJobInput): void;
  workflowDraft(input: BotJobInput, key: string): BotJob;
}

export interface AssistantContextPreview {
  digest: string;
  profile: string;
  model: string;
  origin: string;
  chars: number;
  projects: string[];
  references: BotTurn["references"];
  history: number;
  older: number;
  goal?: string;
  runs: Array<{ id: string; status: string }>;
  memories: string[];
  guides: string[];
  skills: string[];
  attachments: string[];
  instructions: string;
  memory: string;
}

export type AssistantPreviewPort = (
  input: Parameters<BotAnswerPort["answer"]>[0],
) => Promise<AssistantContextPreview>;
