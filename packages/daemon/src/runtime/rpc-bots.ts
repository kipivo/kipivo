import type { DaemonServices } from "./daemon-services.js";
import { createBotRouter } from "../bot/bot-router.js";
import { createBotMcpRouter } from "../bot/bot-mcp.js";
import { createBotWorkbenchRouter } from "../bot/bot-workbench.js";
import { studioRouter } from "../bot/bot-studio.js";
import { createBotLibraryRouter } from "../bot/bot-library.js";
import { createBotAutomationRouter } from "../bot/bot-automations.js";
import { createBotKnowledgeRouter } from "../bot/bot-knowledge.js";
import { createBotJobRouter } from "../bot/bot-jobs.js";
import { createBotPlanRouter } from "../bot/bot-plans.js";
export function botRoutes({
  storage,
  fsStorage,
  clock,
  ids,
  folders,
  engine,
  providerRegistry,
  studio,
  botKnowledge,
  botService,
  botJobs,
  botPlans,
  botAutomations,
  assistant,
  comparisons,
  chatRequests,
  botMcp,
  workbenchRequests,
}: Pick<
  DaemonServices,
  | "storage"
  | "fsStorage"
  | "clock"
  | "ids"
  | "folders"
  | "engine"
  | "providerRegistry"
  | "studio"
  | "botKnowledge"
  | "botService"
  | "botJobs"
  | "botPlans"
  | "botAutomations"
  | "assistant"
  | "comparisons"
  | "chatRequests"
  | "botMcp"
  | "workbenchRequests"
>) {
  return {
    assistant: assistant.router(),
    botMcp: createBotMcpRouter(botMcp),
    botStudio: studioRouter(studio),
    botWorkbench: createBotWorkbenchRouter(
      {
        storage,
        fsStorage,
        folders,
        botService,
        profiles: () => providerRegistry.listWithStatus(),
        active: () => botPlans.active(clock.nowMs()),
      },
      workbenchRequests,
    ),
    botLibrary: createBotLibraryRouter({
      storage,
      botService: {
        create: (input) => botService.create(input),
        isBusy: (id, thread) => botService.isBusy(id, thread) || comparisons.busy(id),
        isBotBusy: (id) => botService.isBotBusy(id) || comparisons.busy(id),
      },
      clock,
      ids,
      skills: engine.skills,
    }),
    botKnowledge: createBotKnowledgeRouter(botKnowledge),
    botAutomations: createBotAutomationRouter(botAutomations),
    botJobs: createBotJobRouter(botJobs),
    botPlans: createBotPlanRouter(botPlans),
    bots: createBotRouter({ storage, botService, clock, folders, comparisons, chatRequests }),
  };
}
