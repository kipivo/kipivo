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
