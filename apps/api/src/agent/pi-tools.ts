import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { BotDispatchResult, BotTurnHooks } from "./runtime";

const contextLimit = 4_096;
const queryLimit = 256;
const promptLimit = 8_000;

function textResult(text: string, isError = false): AgentToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError };
}

const parameters = (key: string, maxLength: number) => ({
  type: "object",
  properties: { [key]: { type: "string", minLength: 1, maxLength } },
  required: [key],
  additionalProperties: false,
});

function readText(args: unknown, key: string, limit: number): string | undefined {
  if (typeof args !== "object" || args === null || Object.keys(args).length !== 1) return;
  const value = (args as Record<string, unknown>)[key];
  if (typeof value !== "string" || value.length > limit || !value.trim()) return;
  return value.trim();
}

export function makeTools(
  hooks: BotTurnHooks,
  signal: AbortSignal,
  dispatchRun: (prompt: string) => Promise<BotDispatchResult>,
): AgentTool[] {
  return [
    {
      name: "workspace_context",
      label: "Read workspace context",
      description:
        "Read this Bot's workspace reference notes. To read a text attachment from one of this Bot's previous Runs, use a query of the form run:<UUID>:diff or run:<UUID>:checks.",
      parameters: parameters("query", queryLimit),
      async execute(_id, args) {
        const query = readText(args, "query", queryLimit);
        if (!query || signal.aborted) return textResult("Workspace context unavailable.", true);
        try {
          const text = await hooks.workspaceContext({ query }, signal);
          return textResult(text.slice(0, contextLimit));
        } catch {
          return textResult("Workspace context unavailable.", true);
        }
      },
    },
    {
      name: "dispatch_run",
      label: "Request a background Run",
      description:
        "Request one background Run for the Bot's configured project. Provide a natural-language task, with the goal and acceptance criteria. Kipivo applies permissions and approval policy.",
      parameters: parameters("prompt", promptLimit),
      replay: "never",
      async execute(_id, args) {
        const prompt = readText(args, "prompt", promptLimit);
        if (!prompt || signal.aborted) return textResult("Invalid Run request.", true);
        const result = await dispatchRun(prompt);
        return textResult(JSON.stringify(result));
      },
    },
  ];
}
