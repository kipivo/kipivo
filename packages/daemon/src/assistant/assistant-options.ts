import type { BotService } from "@kipivo/core";
import type { AssistantStorageSlice } from "@kipivo/storage";
import type { ProviderRegistry } from "../adapters/provider-config.js";
import type { ProactiveOrchestrator } from "./proactive.js";
import type { AssistantExecutors } from "./assistant-executors.js";
import type { AssistantOperations } from "./assistant-operations.js";
import type { AssistantPreviewPort, AssistantStudioPort } from "./ports.js";

export type AssistantOptions = {
  operations: AssistantOperations;
  preview: AssistantPreviewPort;
  db: AssistantStorageSlice;
  studio: AssistantStudioPort;
  registry: ProviderRegistry;
  service: BotService;
  proactive: ProactiveOrchestrator;
  executors: AssistantExecutors;
  now: () => number;
  active: () => boolean;
  desktop: () => boolean;
};
