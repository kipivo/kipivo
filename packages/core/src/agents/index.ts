import { computeApprovalDigest, PolicyEngine, type PolicyDecision } from "../policy/index.js";
import type { HashPort } from "../ports/index.js";

export interface BudgetLimit {
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxTotalTokens?: number;
  maxCostUsd?: number;
}

export interface TokenUsageDelta {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface BudgetSnapshot {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  exceeded: boolean;
  reason?: string;
}

/**
 * Enforces deterministic per-run and per-workspace token & USD cost budgets (ADR-015).
 */
export class BudgetGuard {
  readonly #limit: BudgetLimit;
  #inputTokens = 0;
  #outputTokens = 0;
  #costUsd = 0;

  constructor(limit: BudgetLimit) {
    this.#limit = limit;
  }

  record(delta: TokenUsageDelta): BudgetSnapshot {
    this.#inputTokens += Math.max(0, Math.floor(delta.inputTokens));
    this.#outputTokens += Math.max(0, Math.floor(delta.outputTokens));
    this.#costUsd = Number((this.#costUsd + Math.max(0, delta.costUsd)).toFixed(6));
    return this.snapshot();
  }

  snapshot(): BudgetSnapshot {
    const totalTokens = this.#inputTokens + this.#outputTokens;
    let reason: string | undefined;

    if (
      this.#limit.maxInputTokens !== undefined &&
      this.#inputTokens > this.#limit.maxInputTokens
    ) {
      reason = `Input tokens ${this.#inputTokens} exceeded limit ${this.#limit.maxInputTokens}`;
    } else if (
      this.#limit.maxOutputTokens !== undefined &&
      this.#outputTokens > this.#limit.maxOutputTokens
    ) {
      reason = `Output tokens ${this.#outputTokens} exceeded limit ${this.#limit.maxOutputTokens}`;
    } else if (
      this.#limit.maxTotalTokens !== undefined &&
      totalTokens > this.#limit.maxTotalTokens
    ) {
      reason = `Total tokens ${totalTokens} exceeded limit ${this.#limit.maxTotalTokens}`;
    } else if (this.#limit.maxCostUsd !== undefined && this.#costUsd > this.#limit.maxCostUsd) {
      reason = `Cost $${this.#costUsd.toFixed(4)} exceeded limit $${this.#limit.maxCostUsd.toFixed(4)}`;
    }

    return {
      inputTokens: this.#inputTokens,
      outputTokens: this.#outputTokens,
      totalTokens,
      costUsd: this.#costUsd,
      exceeded: reason !== undefined,
      ...(reason ? { reason } : {}),
    };
  }
}

export type McpTransportKind = "http_sse" | "runner_stdio";

export interface McpServerDescriptor {
  serverId: string;
  transport: McpTransportKind;
  /** HTTP/SSE endpoint or Runner-scoped command identifier. */
  endpoint: string;
  readOnlyByDefault?: boolean;
}

export interface McpToolDescriptor {
  serverId: string;
  toolName: string;
  description: string;
  readOnly?: boolean;
}

export interface McpInvocationDecision {
  actionKind: string;
  digest: string;
  policy: PolicyDecision;
  server: McpServerDescriptor;
  tool: McpToolDescriptor;
}

/**
 * Policy-enforced MCP Host Tool Bridge:
 * Registers HTTP/SSE & Runner-stdio MCP servers/tools and guarantees EVERY MCP invocation
 * traverses Core's PolicyEngine + deterministic SHA-256 Approval(digest) gate.
 */
export class McpToolBridge {
  readonly #servers = new Map<string, McpServerDescriptor>();
  readonly #tools = new Map<string, McpToolDescriptor>();

  registerServer(server: McpServerDescriptor): void {
    this.#servers.set(server.serverId, server);
  }

  registerTool(tool: McpToolDescriptor): void {
    if (!this.#servers.has(tool.serverId)) {
      throw new Error(`MCP server "${tool.serverId}" must be registered before registering tools`);
    }
    this.#tools.set(`${tool.serverId}:${tool.toolName}`, tool);
  }

  listTools(): McpToolDescriptor[] {
    return [...this.#tools.values()];
  }

  evaluateInvocation(input: {
    policy: PolicyEngine;
    hash: HashPort;
    runId: string;
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
    targetPath?: string;
  }): McpInvocationDecision {
    const server = this.#servers.get(input.serverId);
    const tool = this.#tools.get(`${input.serverId}:${input.toolName}`);
    if (!server || !tool) {
      throw new Error(`Unknown MCP tool ${input.serverId}:${input.toolName}`);
    }

    const actionKind = `mcp.${server.serverId}.${tool.toolName}`;
    const digest = computeApprovalDigest(input.hash, actionKind, {
      serverId: server.serverId,
      transport: server.transport,
      toolName: tool.toolName,
      arguments: input.arguments,
      ...(input.targetPath ? { targetPath: input.targetPath } : {}),
    });

    // Even if an MCP server marks a tool readOnly, path traversal & L3 kernel paths are still checked first.
    const policy = input.policy.evaluate({
      runId: input.runId,
      actionKind: tool.readOnly && server.readOnlyByDefault ? "read" : actionKind,
      ...(input.targetPath ? { targetPath: input.targetPath } : {}),
      arguments: input.arguments,
    });

    return {
      actionKind,
      digest,
      policy,
      server,
      tool,
    };
  }
}

export interface ModelProviderProfile {
  name: string;
  provider: "openai" | "anthropic" | "openai-compatible";
  modelId: string;
  baseUrl?: string;
  secretKeyName?: string;
  contextWindow?: number;
  maxTokens?: number;
  priority?: number;
}

interface ProfileHealthState {
  failures: number;
  cooldownUntilMs: number;
}

/**
 * Deterministic multi-model provider pool with automatic failover and exponential cooldown backoff.
 */
export class ProviderPool {
  readonly #profiles: ModelProviderProfile[];
  readonly #health = new Map<string, ProfileHealthState>();
  readonly #baseCooldownMs: number;

  constructor(
    profiles: readonly ModelProviderProfile[],
    options: { baseCooldownMs?: number } = {},
  ) {
    if (profiles.length === 0) {
      throw new Error("ProviderPool requires at least one model profile");
    }
    this.#profiles = [...profiles].sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
    this.#baseCooldownMs = options.baseCooldownMs ?? 5_000;
  }

  listProfiles(): ModelProviderProfile[] {
    return [...this.#profiles];
  }

  selectProfile(nowMs: number, preferredName?: string): ModelProviderProfile {
    const isHealthy = (name: string): boolean => {
      const state = this.#health.get(name);
      return !state || state.cooldownUntilMs <= nowMs;
    };

    if (preferredName) {
      const preferred = this.#profiles.find((p) => p.name === preferredName);
      if (preferred && isHealthy(preferred.name)) {
        return preferred;
      }
    }

    const healthy = this.#profiles.find((p) => isHealthy(p.name));
    if (healthy) {
      return healthy;
    }

    // All profiles are in cooldown: return the one whose cooldown expires earliest
    return [...this.#profiles].sort((a, b) => {
      const aUntil = this.#health.get(a.name)?.cooldownUntilMs ?? 0;
      const bUntil = this.#health.get(b.name)?.cooldownUntilMs ?? 0;
      return aUntil - bUntil;
    })[0]!;
  }

  reportFailure(profileName: string, nowMs: number): { failures: number; cooldownUntilMs: number } {
    const prev = this.#health.get(profileName) ?? { failures: 0, cooldownUntilMs: 0 };
    const failures = prev.failures + 1;
    const backoff = this.#baseCooldownMs * Math.min(2 ** (failures - 1), 32);
    const next = { failures, cooldownUntilMs: nowMs + backoff };
    this.#health.set(profileName, next);
    return next;
  }

  reportSuccess(profileName: string): void {
    this.#health.delete(profileName);
  }
}

export interface CompactableTurn {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  timestamp?: string;
}

export interface CompactionAnchors {
  soulMd?: string;
  agentsMd?: string;
  activeGoalSummary?: string;
  memorySummary?: string;
}

export interface CompactionResult {
  compacted: boolean;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  droppedTurns: number;
  turns: CompactableTurn[];
  summaryBlock?: string;
}

/**
 * Estimates turn token footprint and performs deterministic `<compaction_summary>` compaction
 * while guaranteeing mandatory re-injection of SOUL.md, AGENTS.md, and active Goal/Memory anchors.
 */
export class ContextCompactor {
  readonly #contextWindowTokens: number;
  readonly #triggerRatio: number;
  readonly #keepRecentTurns: number;

  constructor(
    options: { contextWindowTokens?: number; triggerRatio?: number; keepRecentTurns?: number } = {},
  ) {
    this.#contextWindowTokens = options.contextWindowTokens ?? 128_000;
    this.#triggerRatio = options.triggerRatio ?? 0.78;
    this.#keepRecentTurns = Math.max(2, options.keepRecentTurns ?? 6);
  }

  estimateTokens(turns: readonly CompactableTurn[]): number {
    let chars = 0;
    for (const turn of turns) {
      chars += turn.content.length + 16;
    }
    return Math.ceil(chars / 4);
  }

  compact(turns: readonly CompactableTurn[], anchors: CompactionAnchors = {}): CompactionResult {
    const before = this.estimateTokens(turns);
    const threshold = Math.floor(this.#contextWindowTokens * this.#triggerRatio);

    if (before < threshold || turns.length <= this.#keepRecentTurns) {
      return {
        compacted: false,
        estimatedTokensBefore: before,
        estimatedTokensAfter: before,
        droppedTurns: 0,
        turns: [...turns],
      };
    }

    const splitIdx = Math.max(0, turns.length - this.#keepRecentTurns);
    const older = turns.slice(0, splitIdx);
    const recent = turns.slice(splitIdx);

    const bullets = older.map((turn, idx) => {
      const normalized = turn.content.replace(/\s+/g, " ").trim();
      const snippet = normalized.length > 160 ? `${normalized.slice(0, 157)}...` : normalized;
      return `- [turn ${idx + 1} ${turn.role}] ${snippet}`;
    });

    const reinjectedSections: string[] = [];
    if (anchors.soulMd) reinjectedSections.push(`<soul>\n${anchors.soulMd.trim()}\n</soul>`);
    if (anchors.agentsMd)
      reinjectedSections.push(`<agents>\n${anchors.agentsMd.trim()}\n</agents>`);
    if (anchors.activeGoalSummary) {
      reinjectedSections.push(`<active_goal>\n${anchors.activeGoalSummary.trim()}\n</active_goal>`);
    }
    if (anchors.memorySummary) {
      reinjectedSections.push(
        `<workspace_memory>\n${anchors.memorySummary.trim()}\n</workspace_memory>`,
      );
    }

    const summaryBlock = [
      "<compaction_summary>",
      `Compacted ${older.length} earlier turns to preserve context budget.`,
      ...bullets.slice(-20),
      "</compaction_summary>",
      ...reinjectedSections,
    ].join("\n\n");

    const compactedTurns: CompactableTurn[] = [
      { role: "system", content: summaryBlock },
      ...recent,
    ];
    const after = this.estimateTokens(compactedTurns);

    return {
      compacted: true,
      estimatedTokensBefore: before,
      estimatedTokensAfter: after,
      droppedTurns: older.length,
      turns: compactedTurns,
      summaryBlock,
    };
  }
}

export interface SubagentInvocationPlan {
  subagentId: string;
  parentRunId: string;
  role: string;
  prompt: string;
  allowedTools: string[];
  sharedBudget: BudgetGuard;
}

/**
 * Creates a scoped subagent invocation plan sharing the parent run's `BudgetGuard`
 * so parallel or delegated subagents can never bypass the parent run's token/USD cap.
 */
export function createSubagentPlan(input: {
  subagentId: string;
  parentRunId: string;
  role: string;
  prompt: string;
  allowedTools?: readonly string[];
  parentBudget: BudgetGuard;
}): SubagentInvocationPlan {
  if (input.parentBudget.snapshot().exceeded) {
    throw new Error("Cannot spawn subagent: parent run budget is already exceeded");
  }
  return {
    subagentId: input.subagentId,
    parentRunId: input.parentRunId,
    role: input.role,
    prompt: input.prompt,
    allowedTools: [...(input.allowedTools ?? ["read", "list", "grep", "git_diff"])],
    sharedBudget: input.parentBudget,
  };
}
