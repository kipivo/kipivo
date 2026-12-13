import { botSkillGuidance } from "./bot-skills.js";
import fs from "node:fs";
import path from "node:path";
import {
  Agent,
  type AgentTool,
  type AgentToolResult,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as streamOpenAi } from "@earendil-works/pi-ai/api/openai-completions";
import {
  ContextCompactor,
  ProviderPool,
  redactSecrets,
  type BudgetGuard,
  type CompactableTurn,
  type CompactionAnchors,
  type HarnessAdapterPort,
  type HarnessRunContext,
  type HarnessRunResult,
  type McpToolDescriptor,
  type ModelProviderProfile,
} from "@kipivo/core";

export interface TranscriptRecord {
  runId: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  checkpointId?: string;
  timestamp: string;
}

export interface PiHarnessAdapterOptions {
  meter?: (
    ctx: HarnessRunContext,
    profile: ModelProviderProfile,
    chars: number,
  ) =>
    | ((
        stats?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number },
        outputChars?: number,
      ) => void)
    | undefined;
  provider?: "openai" | "anthropic";
  modelId?: string;
  baseUrl?: string;
  apiKey?: string;
  /** Optional static multi-model ProviderPool with automatic failover. */
  providerPool?: ProviderPool;
  /** Optional dynamic ProviderPool snapshot supplier (hot-swapped by ProviderRegistry). */
  getProviderPool?: () => ProviderPool;
  /** Optional unified API key resolver matching ProviderRegistry.resolveApiKeyForProfile. */
  resolveApiKeyForProfile?: (profile: ModelProviderProfile) => string | undefined;
  /** Optional secret resolver (e.g. ~/.kipivo/secrets.vault.json) for provider API keys. */
  resolveApiKey?: (secretKeyName: string) => string | undefined;
  streamFn?: StreamFn;
  /** Optional token/cost budget guard enforced on every assistant turn. */
  budget?: BudgetGuard;
  /** Optional context compactor + mandatory SOUL/AGENTS/Goal re-injection anchors. */
  compactor?: ContextCompactor;
  compactionAnchors?: CompactionAnchors;
  /** Optional directory where redacted Session Tree JSONL transcripts are persisted. */
  transcriptDir?: string;
  /** Optional MCP tools exposed to pi and strictly bridged through PolicyEngine + RunnerPort. */
  mcpTools?: readonly McpToolDescriptor[];
  /** Optional @kipivo/context compiler hook that wraps task prompt with host <system-reminder>. */
  compileRunPrompt?: (ctx: HarnessRunContext) => string;
}

interface ActiveSessionHandle {
  agent: Agent;
  queuedSteers: string[];
  interruptSteers: string[];
}

const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function profileToPiModel(
  profile: ModelProviderProfile,
): Model<"openai-completions"> | Model<"anthropic-messages"> {
  if (profile.provider === "anthropic") {
    return {
      id: profile.modelId,
      name: profile.modelId,
      api: "anthropic-messages",
      provider: "anthropic",
      baseUrl: profile.baseUrl ?? "https://api.anthropic.com",
      reasoning: true,
      input: ["text"],
      cost: DEFAULT_COST,
      contextWindow: profile.contextWindow ?? 200_000,
      maxTokens: profile.maxTokens ?? 8192,
    };
  }
  return {
    id: profile.modelId,
    name: profile.modelId,
    api: "openai-completions",
    provider: "openai",
    baseUrl: profile.baseUrl ?? "https://api.openai.com/v1",
    reasoning: true,
    input: ["text"],
    cost: DEFAULT_COST,
    contextWindow: profile.contextWindow ?? 200_000,
    maxTokens: profile.maxTokens ?? 8192,
  };
}

function appendTranscriptRecord(transcriptDir: string, record: TranscriptRecord): void {
  fs.mkdirSync(transcriptDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(transcriptDir, `${record.runId}.jsonl`);
  const sanitized: TranscriptRecord = {
    ...record,
    content: redactSecrets(record.content),
  };
  fs.appendFileSync(filePath, `${JSON.stringify(sanitized)}\n`, { encoding: "utf8", mode: 0o600 });
}

export function readTranscriptRecords(
  transcriptDir: string,
  runId: string,
  stopAtCheckpointId?: string | null,
): TranscriptRecord[] {
  const filePath = path.join(transcriptDir, `${runId}.jsonl`);
  if (!fs.existsSync(filePath)) return [];
  const lines = fs
    .readFileSync(filePath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0);
  const out: TranscriptRecord[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as TranscriptRecord;
      out.push(parsed);
      if (stopAtCheckpointId && parsed.checkpointId === stopAtCheckpointId) {
        break;
      }
    } catch {
      // Skip malformed line
    }
  }
  if (stopAtCheckpointId && out.at(-1)?.checkpointId !== stopAtCheckpointId) return [];
  return out;
}

function matchesModelProfile(profile: ModelProviderProfile, requested: string): boolean {
  const normalized = requested.trim().toLowerCase();
  if (!normalized) return false;
  return (
    profile.name.toLowerCase() === normalized ||
    profile.modelId.toLowerCase() === normalized ||
    `${profile.provider}/${profile.modelId}`.toLowerCase() === normalized
  );
}

class ProviderStreamError extends Error {}

export class PiHarnessAdapter implements HarnessAdapterPort {
  readonly name = "pi";
  readonly #options: PiHarnessAdapterOptions;
  readonly #activeSessions = new Map<string, ActiveSessionHandle>();

  constructor(options: PiHarnessAdapterOptions = {}) {
    this.#options = options;
  }

  /**
   * Injects a real-time steering directive into a live running pi session.
   * - `interrupt`: aborts current streaming turn and immediately queues a steering turn.
   * - `queue`: appends directive to execute right after the active turn completes.
   */
  steerRun(runId: string, message: string, mode: "queue" | "interrupt"): boolean {
    const handle = this.#activeSessions.get(runId);
    if (!handle) return false;
    if (mode === "interrupt") {
      handle.interruptSteers.push(message);
      handle.agent.abort();
      return true;
    }
    handle.queuedSteers.push(message);
    return true;
  }

  async runSession(ctx: HarnessRunContext): Promise<HarnessRunResult> {
    if (ctx.signal.aborted) {
      throw new Error("Run cancelled before harness execution");
    }

    // Capture the active ProviderPool snapshot once per run so mid-flight saves
    // never disrupt an already-running session while new runs pick up updates immediately.
    const pool =
      this.#options.getProviderPool?.() ??
      this.#options.providerPool ??
      new ProviderPool([
        {
          name: "default",
          provider: this.#options.provider ?? "openai",
          modelId:
            this.#options.modelId ??
            (this.#options.provider === "anthropic" ? "claude-sonnet-4-5" : "gpt-5-codex"),
          ...(this.#options.baseUrl ? { baseUrl: this.#options.baseUrl } : {}),
        },
      ]);

    const requestedProfile = ctx.modelProfile ?? ctx.run.modelProfile ?? ctx.task.modelProfile;
    const mode =
      ctx.modelSelectionMode ??
      ctx.run.modelSelectionMode ??
      ctx.task.modelSelectionMode ??
      (requestedProfile ? "pinned" : "auto");

    const allProfiles = pool.listProfiles();
    const matchedProfile = requestedProfile
      ? (allProfiles.find((p) => p.name === requestedProfile) ??
        allProfiles.find((p) => matchesModelProfile(p, requestedProfile)))
      : undefined;

    if (mode === "pinned") {
      if (!requestedProfile) {
        throw new Error("Model selection mode is 'pinned' but no modelProfile was specified");
      }
      if (!matchedProfile) {
        const available = allProfiles.map((p) => p.name).join(", ");
        throw new Error(
          `Pinned model profile "${requestedProfile}" not found in provider registry (available: ${available})`,
        );
      }
      try {
        const result = await this.#runWithProfile(ctx, matchedProfile);
        pool.reportSuccess(matchedProfile.name);
        return result;
      } catch (err) {
        if (ctx.signal.aborted) {
          throw new Error("Run cancelled");
        }
        if (err instanceof Error && err.message.startsWith("BudgetGuard aborted run")) {
          throw err;
        }
        pool.reportFailure(matchedProfile.name, Date.now());
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Pinned model profile "${matchedProfile.name}" failed: ${detail}`);
      }
    }

    // Track dispatch before awaiting a response: a timeout can follow a successful write.
    let safeToRestart = true;
    const execute = ctx.executeTool;
    ctx = {
      ...ctx,
      executeTool: async (request) => {
        const readOnly = ["read", "grep", "git_diff"].includes(request.toolName);
        if (!readOnly) safeToRestart = false;
        try {
          const result = await execute(request);
          if (!result.ok) safeToRestart = false;
          return result;
        } catch (err) {
          safeToRestart = false;
          throw err;
        }
      },
    };
    const attempted = new Set<string>();
    const candidates: ModelProviderProfile[] = [];
    if (mode === "fallback" && matchedProfile) {
      candidates.push(matchedProfile);
    }

    const maxAttempts = allProfiles.length;
    let lastError: unknown = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (ctx.signal.aborted) {
        throw new Error("Run cancelled");
      }

      let profile: ModelProviderProfile | undefined = candidates.shift();
      if (!profile) {
        const selected = pool.selectProfile(Date.now());
        profile = attempted.has(selected.name)
          ? allProfiles.find((p) => !attempted.has(p.name))
          : selected;
      }
      if (!profile || attempted.has(profile.name)) break;
      attempted.add(profile.name);

      try {
        const result = await this.#runWithProfile(ctx, profile);
        pool.reportSuccess(profile.name);
        return result;
      } catch (err) {
        if (ctx.signal.aborted) {
          throw new Error("Run cancelled");
        }
        if (!safeToRestart || ctx.canRetry?.() === false || !(err instanceof ProviderStreamError))
          throw err;
        lastError = err;
        pool.reportFailure(profile.name, Date.now());
      }
    }

    throw lastError instanceof Error ? lastError : new Error("All provider profiles failed");
  }

  async #runWithProfile(
    ctx: HarnessRunContext,
    profile: ModelProviderProfile,
  ): Promise<HarnessRunResult> {
    ctx.reportModel?.(profile.name, profile.provider, profile.modelId);
    const model = profileToPiModel(profile);
    const resolvedKey =
      this.#options.resolveApiKeyForProfile?.(profile) ??
      (profile.secretKeyName ? this.#options.resolveApiKey?.(profile.secretKeyName) : undefined) ??
      this.#options.apiKey;

    if (!resolvedKey && !this.#options.streamFn)
      throw new Error("Missing API key. Save it in Settings → Provider Keys.");
    const tools = createRunnerBridgedTools(
      {
        ...ctx,
        executeTool: async (input) => {
          const result = await ctx.executeTool(input);
          const dir = this.#options.transcriptDir;
          if (!ctx.run.environment && dir && result.ok && input.toolName === "checkpoint_create") {
            const { checkpointId } = JSON.parse(result.outputJson);
            if (typeof checkpointId === "string")
              appendTranscriptRecord(dir, {
                runId: ctx.run.id,
                role: "tool",
                content: "Checkpoint",
                checkpointId,
                timestamp: new Date().toISOString(),
              });
          }
          return result;
        },
      },
      this.#options.mcpTools ?? [],
    );
    const skillIndex = ctx.run.environment
      ? botSkillGuidance(ctx.skills)
      : ctx.skills.length > 0
        ? `\n\nAvailable Skills (SKILL.md):\n${ctx.skills.map((s) => `- ${s.name} (${s.scope}): ${s.description}`).join("\n")}`
        : "";

    // Restore forked parent transcript history if this run was forked from a parent/checkpoint
    let forkHistoryBlock = "";
    if (this.#options.transcriptDir && ctx.run.parentRunId) {
      const parentRecords = readTranscriptRecords(
        this.#options.transcriptDir,
        ctx.run.parentRunId,
        ctx.run.forkFromCheckpointId,
      );
      if (parentRecords.length > 0) {
        const compactor = this.#options.compactor ?? new ContextCompactor();
        const turns: CompactableTurn[] = parentRecords.map((r) => ({
          role: r.role,
          content: r.content,
          timestamp: r.timestamp,
        }));
        const compacted = compactor.compact(turns, this.#options.compactionAnchors);
        forkHistoryBlock = [
          "<forked_session_history>",
          ...compacted.turns.map((t) => `[${t.role}] ${t.content}`),
          "</forked_session_history>",
        ].join("\n");
      }
    }

    const systemPrompt = [
      "You are Kipivo's local-first engineering agent.",
      `Workspace: ${ctx.run.workspaceId} | Project: ${ctx.project.name} (${ctx.project.kind}) | ModelProfile: ${profile.name}`,
      "All file, search, diff, checkpoint, and shell tools execute inside Kipivo Runner's isolated workspace boundary.",
      skillIndex,
      forkHistoryBlock,
    ]
      .filter(Boolean)
      .join("\n");

    const baseStream: StreamFn =
      this.#options.streamFn ??
      ((m, context, options) => {
        const mergedOptions = {
          ...options,
          ...(resolvedKey ? { apiKey: resolvedKey } : {}),
        };
        if (m.api === "anthropic-messages") {
          return streamAnthropic(m as Model<"anthropic-messages">, context, mergedOptions);
        }
        return streamOpenAi(m as Model<"openai-completions">, context, mergedOptions);
      });

    let charge: ReturnType<NonNullable<PiHarnessAdapterOptions["meter"]>>;
    const streamFn: StreamFn = (m, context, options) => {
      // Pi can request a final round after a tool abort. Stop before metering or dispatch.
      if (ctx.signal.aborted || options?.signal?.aborted) throw new Error("Run cancelled");
      charge?.();
      charge = this.#options.meter?.(ctx, profile, JSON.stringify(context).length);
      return baseStream(m, context, options);
    };
    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        tools,
      },
      streamFn,
    });

    const handle: ActiveSessionHandle = {
      agent,
      queuedSteers: [],
      interruptSteers: [],
    };
    this.#activeSessions.set(ctx.run.id, handle);

    const onRunAbort = () => {
      agent.abort();
    };
    ctx.signal.addEventListener("abort", onRunAbort, { once: true });

    let lastAssistantText = "";
    let budgetExceededReason: string | null = null;
    let streamErrorReason: string | null = null;
    // Bot conversation state lives in Core. Keep compiled preferences and source out of logs.
    const transcriptDir = ctx.run.environment ? undefined : this.#options.transcriptDir;

    const unsubscribe = agent.subscribe((event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        const delta = event.assistantMessageEvent.delta;
        lastAssistantText += delta;
        ctx.emitStreamChunk("token.delta", { delta });
      } else if (event.type === "message_end") {
        const msg = event.message as {
          role?: string;
          stopReason?: string;
          errorMessage?: string;
          usage?: { input?: number; output?: number; cost?: { total?: number } };
        };
        if (msg.role === "assistant") {
          charge?.(msg.usage, JSON.stringify(event.message).length);
          charge = undefined;
        }
        if (msg.role === "assistant" && msg.stopReason === "error") {
          streamErrorReason = msg.errorMessage ?? "Provider stream error";
        }
        if (this.#options.budget && msg.role === "assistant" && msg.usage) {
          const snap = this.#options.budget.record({
            inputTokens: msg.usage.input ?? 0,
            outputTokens: msg.usage.output ?? 0,
            costUsd: msg.usage.cost?.total ?? 0,
          });
          if (snap.exceeded) {
            budgetExceededReason = snap.reason ?? "Run budget exceeded";
            agent.abort();
          }
        }
      } else if (event.type === "tool_execution_start") {
        ctx.emitStreamChunk("tool.call", {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ...(ctx.run.environment ? {} : { args: event.args }),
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

      let directive = promptInput;
      for (;;) {
        if (ctx.signal.aborted || budgetExceededReason) break;
        if (transcriptDir) {
          appendTranscriptRecord(transcriptDir, {
            runId: ctx.run.id,
            role: "user",
            content: directive,
            timestamp: new Date().toISOString(),
          });
        }

        streamErrorReason = null;
        lastAssistantText = "";
        try {
          await agent.prompt(directive);
        } catch (err) {
          if (handle.interruptSteers.length === 0 || budgetExceededReason) throw err;
        }
        const stateError =
          streamErrorReason ??
          (agent.state as { errorMessage?: string; error?: string }).errorMessage ??
          (agent.state as { error?: string }).error;
        if (stateError && handle.interruptSteers.length === 0 && !budgetExceededReason) {
          throw new ProviderStreamError(`Provider stream error (${profile.name}): ${stateError}`);
        }

        // A follow-up can itself be interrupted. Apply the same checks on every turn.
        const next = handle.interruptSteers.shift() ?? handle.queuedSteers.shift();
        if (!next) break;
        directive = `[Live Human Steering Directive]: ${next}`;
      }

      if (ctx.signal.aborted) {
        throw new Error("Run cancelled");
      }

      if (budgetExceededReason) {
        throw new Error(`BudgetGuard aborted run: ${budgetExceededReason}`);
      }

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

      const summary = lastAssistantText || "Session completed";
      if (transcriptDir) {
        appendTranscriptRecord(transcriptDir, {
          runId: ctx.run.id,
          role: "assistant",
          content: summary,
          timestamp: new Date().toISOString(),
        });
      }
      return {
        summary,
        resolvedProfileName: profile.name,
        resolvedProvider: profile.provider,
        resolvedModelId: profile.modelId,
      };
    } finally {
      charge?.();
      ctx.signal.removeEventListener("abort", onRunAbort);
      unsubscribe();
      this.#activeSessions.delete(ctx.run.id);
    }
  }
}

function createRunnerBridgedTools(
  ctx: HarnessRunContext,
  mcpTools: readonly McpToolDescriptor[],
): AgentTool[] {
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

  const editTool: AgentTool = {
    name: "edit",
    label: "Edit File",
    description: "Replace an exact target snippet in a file inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        target: { type: "string" },
        replacement: { type: "string" },
      },
      required: ["path", "target", "replacement"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { path: string; target: string; replacement: string };
      const res = await ctx.executeTool({
        toolName: "edit",
        targetPath: p.path,
        arguments: { path: p.path, target: p.target, replacement: p.replacement },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  const listTool: AgentTool = {
    name: "list",
    label: "List Directory",
    description: "List files and directories inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = (params ?? {}) as { path?: string };
      const res = await ctx.executeTool({
        toolName: "list",
        ...(p.path ? { targetPath: p.path } : {}),
        arguments: { path: p.path ?? "." },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  const grepTool: AgentTool = {
    name: "grep",
    label: "Search Worktree",
    description: "Search for a text pattern inside the isolated project worktree",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string" },
        maxMatches: { type: "number" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = params as { pattern: string; path?: string; maxMatches?: number };
      const res = await ctx.executeTool({
        toolName: "grep",
        ...(p.path ? { targetPath: p.path } : {}),
        arguments: {
          pattern: p.pattern,
          ...(p.path ? { path: p.path } : {}),
          ...(p.maxMatches !== undefined ? { maxMatches: p.maxMatches } : {}),
        },
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  const gitDiffTool: AgentTool = {
    name: "git_diff",
    label: "Worktree Git Diff",
    description: "Inspect the unified git diff of changes in the isolated worktree",
    parameters: {
      type: "object",
      properties: { baseRef: { type: "string" } },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = (params ?? {}) as { baseRef?: string };
      const res = await ctx.executeTool({
        toolName: "git_diff",
        arguments: p.baseRef ? { baseRef: p.baseRef } : {},
      });
      return wrapResult(res.outputJson, res.ok);
    },
  };

  const checkpointTool: AgentTool = {
    name: "checkpoint_create",
    label: "Create Checkpoint",
    description: "Commit a snapshot checkpoint inside the isolated worktree branch",
    parameters: {
      type: "object",
      properties: { message: { type: "string" } },
      additionalProperties: false,
    },
    execute: async (_id, params) => {
      const p = (params ?? {}) as { message?: string };
      const res = await ctx.executeTool({
        toolName: "checkpoint_create",
        arguments: p.message ? { message: p.message } : {},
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

  const bridgedMcpTools: AgentTool[] = mcpTools.map((tool) => {
    const actionName = `mcp.${tool.serverId}.${tool.toolName}`;
    return {
      name: actionName,
      label: `${tool.serverId}:${tool.toolName}`,
      description: `${tool.description} (PolicyEngine & Approval gated)`,
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: true,
      },
      execute: async (_id, params) => {
        const args =
          params && typeof params === "object" ? (params as Record<string, unknown>) : {};
        const res = await ctx.executeTool({
          toolName: actionName,
          arguments: args,
        });
        return wrapResult(res.outputJson, res.ok);
      },
    };
  });

  return [
    readTool,
    writeTool,
    editTool,
    listTool,
    grepTool,
    gitDiffTool,
    checkpointTool,
    bashTool,
    ...bridgedMcpTools,
  ];
}
