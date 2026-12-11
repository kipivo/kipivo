import {
  Agent,
  type AgentTool,
  type AgentToolResult,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as streamOpenAi } from "@earendil-works/pi-ai/api/openai-completions";
import type { HarnessAdapterPort, HarnessRunContext, HarnessRunResult } from "@kipivo/core";

export interface PiHarnessAdapterOptions {
  provider?: "openai" | "anthropic";
  modelId?: string;
  baseUrl?: string;
  apiKey?: string;
  streamFn?: StreamFn;
  /** Optional @kipivo/context compiler hook that wraps task prompt with host <system-reminder>. */
  compileRunPrompt?: (ctx: HarnessRunContext) => string;
}

const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export class PiHarnessAdapter implements HarnessAdapterPort {
  readonly name = "pi";
  readonly #options: PiHarnessAdapterOptions;

  constructor(options: PiHarnessAdapterOptions = {}) {
    this.#options = options;
  }

  async runSession(ctx: HarnessRunContext): Promise<HarnessRunResult> {
    const provider = this.#options.provider ?? "openai";
    const model: Model<"openai-completions"> | Model<"anthropic-messages"> =
      provider === "anthropic"
        ? {
            id: this.#options.modelId ?? "claude-sonnet-4-5",
            name: this.#options.modelId ?? "claude-sonnet-4-5",
            api: "anthropic-messages",
            provider: "anthropic",
            baseUrl: this.#options.baseUrl ?? "https://api.anthropic.com",
            reasoning: true,
            input: ["text"],
            cost: DEFAULT_COST,
            contextWindow: 200_000,
            maxTokens: 8192,
          }
        : {
            id: this.#options.modelId ?? "gpt-5-codex",
            name: this.#options.modelId ?? "gpt-5-codex",
            api: "openai-completions",
            provider: "openai",
            baseUrl: this.#options.baseUrl ?? "https://api.openai.com/v1",
            reasoning: true,
            input: ["text"],
            cost: DEFAULT_COST,
            contextWindow: 200_000,
            maxTokens: 8192,
          };

    const tools = createRunnerBridgedTools(ctx);
    const skillIndex =
      ctx.skills.length > 0
        ? `\n\nAvailable Skills (SKILL.md):\n${ctx.skills.map((s) => `- ${s.name} (${s.scope}): ${s.description}`).join("\n")}`
        : "";

    const systemPrompt = [
      "You are Kipivo's local-first engineering agent.",
      `Workspace: ${ctx.run.workspaceId} | Project: ${ctx.project.name} (${ctx.project.kind})`,
      "All file and shell tools execute inside Kipivo Runner's isolated workspace boundary.",
      skillIndex,
    ]
      .filter(Boolean)
      .join("\n");

    const streamFn: StreamFn =
      this.#options.streamFn ??
      ((m, context, options) => {
        const mergedOptions = {
          ...options,
          ...(this.#options.apiKey ? { apiKey: this.#options.apiKey } : {}),
        };
        if (m.api === "anthropic-messages") {
          return streamAnthropic(m as Model<"anthropic-messages">, context, mergedOptions);
        }
        return streamOpenAi(m as Model<"openai-completions">, context, mergedOptions);
      });

    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        tools,
      },
      streamFn,
    });

    let lastAssistantText = "";

    const unsubscribe = agent.subscribe((event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        const delta = event.assistantMessageEvent.delta;
        lastAssistantText += delta;
        ctx.emitStreamChunk("token.delta", { delta });
      } else if (event.type === "tool_execution_start") {
        ctx.emitStreamChunk("tool.call", {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
        });
      } else if (event.type === "tool_execution_end") {
        ctx.emitStreamChunk("tool.result", {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: event.isError,
        });
      }
    });

    try {
      const promptInput = this.#options.compileRunPrompt
        ? this.#options.compileRunPrompt(ctx)
        : ctx.task.prompt;
      await agent.prompt(promptInput);
      if (!lastAssistantText) {
        const messages = agent.state.messages;
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const msg = messages[i];
          if (msg && msg.role === "assistant" && Array.isArray(msg.content)) {
            const texts = msg.content
              .filter((part): part is { type: "text"; text: string } => part.type === "text")
              .map((part) => part.text);
            if (texts.length > 0) {
              lastAssistantText = texts.join("\n");
              break;
            }
          }
        }
      }
      return { summary: lastAssistantText || "Session completed" };
    } finally {
      unsubscribe();
    }
  }
}

function createRunnerBridgedTools(ctx: HarnessRunContext): AgentTool[] {
  const wrapResult = (outputJson: string, ok: boolean): AgentToolResult<{ ok: boolean }> => ({
    content: [{ type: "text", text: outputJson }],
    details: { ok },
  });

  const readTool: AgentTool = {
    name: "read",
    label: "Read File",
    description: "Read a file inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { path: string };
      const res = await ctx.executeTool({
        toolName: "read",
        targetPath: p.path,
        arguments: { path: p.path },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  const writeTool: AgentTool = {
    name: "write",
    label: "Write File",
    description: "Write a file inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { path: string; content: string };
      const res = await ctx.executeTool({
        toolName: "write",
        targetPath: p.path,
        arguments: { path: p.path, content: p.content },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  const bashTool: AgentTool = {
    name: "bash",
    label: "Run Shell Command",
    description: "Execute a shell command inside the isolated project worktree (approval-gated)",
    parameters: {
      type: "object",
      properties: { cmd: { type: "string" } },
      required: ["cmd"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { cmd: string };
      const res = await ctx.executeTool({
        toolName: "bash",
        arguments: { cmd: p.cmd },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  return [readTool, writeTool, bashTool];
}
