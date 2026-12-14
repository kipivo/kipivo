import { validateToolArguments, type Tool, type ToolCall } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";

type Outcome = { text: string; isError?: boolean };
export type PiHandler = (call: ToolCall, signal: AbortSignal) => Promise<Outcome>;
export type PiGroup = { tools: Tool[]; execute: PiHandler };

function unique<T extends Tool>(tools: T[]) {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name) || !/^(?:mcp\.[\w-]{1,64}\.)?[\w-]{1,64}$/.test(tool.name))
      throw Error("PI_INVALID_TOOL");
    names.add(tool.name);
  }
  return tools;
}
// The runner keeps ownership of policy, approval and workspace execution.
export function runnerCatalog(tools: AgentTool[]) {
  return unique(tools).map((tool) => ({
    ...tool,
    execute: ((...args) => {
      args[2]?.throwIfAborted();
      return tool.execute(...args);
    }) as AgentTool["execute"],
  }));
}
export function chatCatalog(groups: PiGroup[]): PiGroup {
  const tools = unique(groups.flatMap((g) => g.tools));
  return {
    tools,
    async execute(call, signal) {
      signal.throwIfAborted();
      const group = groups.find((g) => g.tools.some((t) => t.name === call.name));
      if (group && !call.argumentsError) {
        try {
          const args = validateToolArguments(
            tools.find((t) => t.name === call.name)!,
            call,
          );
          return await group.execute({ ...call, arguments: args }, signal);
        } catch {
          signal.throwIfAborted();
        }
      }
      return {
        isError: true,
        text: "Tool unavailable or invalid arguments. Do not retry automatically.",
      };
    },
  };
}
