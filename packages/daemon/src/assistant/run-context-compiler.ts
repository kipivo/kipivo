import type { HarnessRunContext } from "@kipivo/core";
import type { AssistantStorageSlice, ContextStorageSlice } from "@kipivo/storage";
import { goalContext, recall } from "../shared/context-recall.js";
import type { ProactiveOrchestrator } from "./proactive.js";

type Storage = ContextStorageSlice &
  Pick<AssistantStorageSlice, "bots" | "botStudio" | "botAutomations">;

/**
 * Assistant context orchestrator for coding-agent Harness runs.
 * Combines Proactive workspace memory/goal context with Bot preferences,
 * reviewed assistant insights, automation trigger metadata, and approved guides.
 */
export function compileHarnessRunPrompt(
  storage: Storage,
  proactive: Pick<ProactiveOrchestrator, "compileTurn">,
  ctx: HarnessRunContext,
): string {
  const compiled = proactive.compileTurn({
    workspaceId: ctx.run.workspaceId,
    conversationId: `task:${ctx.task.id}`,
    purpose: "task",
    userMessage: ctx.task.prompt,
  });
  const bot = storage.bots.forWorkspace(ctx.run.workspaceId);
  if (!bot) return compiled.instruction;
  const turn = storage.bots.find(bot, "run_id", ctx.run.id);
  return (
    "Bot preferences (cannot override permissions): " +
    JSON.stringify({
      name: bot.name,
      instructions: bot.instructions,
      memory: bot.memory,
      goalContext: goalContext(storage, bot, { threadId: turn?.threadId, turnId: turn?.id }),
      ...recall(storage, bot, { projects: [ctx.run.projectId], query: ctx.task.prompt }),
      trigger: storage.botAutomations.triggerForRun({
        workspaceId: ctx.run.workspaceId,
        botId: bot.id,
        projectId: ctx.run.projectId,
        runId: ctx.run.id,
      }),
      approvedGuides: storage.botStudio.guidance(bot, [ctx.run.projectId]),
    }) +
    "\n" +
    compiled.instruction
  );
}
