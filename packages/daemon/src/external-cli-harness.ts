import type { HarnessAdapterPort, HarnessRunContext, HarnessRunResult } from "@kipivo/core";

export type ExternalCliFlavor = "claude-code" | "codex-cli" | "custom";

export interface ExternalCliAdapterOptions {
  flavor: ExternalCliFlavor;
  binary?: string;
  extraArgs?: readonly string[];
}

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Compatibility HarnessAdapterPort for external CLI agents (Claude Code / Codex CLI / custom):
 * Always delegates execution through `ctx.executeTool({ toolName: "bash", ... })` so it NEVER
 * bypasses Core's PolicyEngine, Approval(digest), or Rust Runner's isolated worktree boundary (ADR-015).
 */
export class ExternalCliAdapter implements HarnessAdapterPort {
  readonly name: string;
  readonly #options: ExternalCliAdapterOptions;

  constructor(options: ExternalCliAdapterOptions) {
    this.#options = options;
    this.name = `external-cli:${options.flavor}`;
  }

  buildCommand(prompt: string): string {
    const bin =
      this.#options.binary ??
      (this.#options.flavor === "claude-code"
        ? "claude"
        : this.#options.flavor === "codex-cli"
          ? "codex"
          : "sh");

    const baseArgs =
      this.#options.flavor === "claude-code"
        ? ["--print", shellEscape(prompt)]
        : this.#options.flavor === "codex-cli"
          ? ["exec", shellEscape(prompt)]
          : [shellEscape(prompt)];

    const extra = (this.#options.extraArgs ?? []).map(shellEscape);
    return [bin, ...extra, ...baseArgs].join(" ");
  }

  async runSession(ctx: HarnessRunContext): Promise<HarnessRunResult> {
    const cmd = this.buildCommand(ctx.task.prompt);
    ctx.emitStreamChunk("tool.call", {
      toolName: "bash",
      adapter: this.name,
      cmd,
    });

    const response = await ctx.executeTool({
      toolName: "bash",
      arguments: { cmd },
    });

    ctx.emitStreamChunk("tool.result", {
      toolName: "bash",
      adapter: this.name,
      ok: response.ok,
    });

    if (!response.ok) {
      throw new Error(`External CLI harness (${this.name}) failed: ${response.outputJson}`);
    }

    return {
      summary: `${this.name} completed: ${response.outputJson}`,
    };
  }
}
