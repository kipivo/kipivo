import type { MeteredModel, UsageReservation } from "./metering";
import {
  executorName,
  id,
  label,
  modelName,
  prompt,
  promptMaxLength,
  type mcpCall,
} from "@kipivo/protocol";
import { z } from "zod";

export const botReferenceBudget = 3_000;
export const botPromptLimit = promptMaxLength + botReferenceBudget;

export interface BotTurnInput {
  /** Stable ID of the persisted user message or trigger for this turn. */
  turnId: string;
  systemPrompt: string;
  /** Oldest first. Pass only history already authorized for this Bot. */
  history: readonly { role: "user" | "assistant"; content: string }[];
  prompt: string;
  signal?: AbortSignal;
  readOnly?: true;
}

export type BotRuntimeEvent = { type: "text_delta"; delta: string } | { type: "text_reset" };

export type BotDispatchResult =
  | { status: "queued"; runId: string }
  | { status: "approval_required"; approvalId: string }
  | { status: "rejected" };

export const subagentInput = z
  .strictObject({
    title: label,
    prompt,
    projectId: id.optional(),
    executor: executorName.optional(),
    model: modelName.optional(),
    label: label.optional(),
  })
  .refine((input) => !Object.values(input).some((value) => value?.includes("\0")));

export type BotSubagentResult =
  | { status: "queued"; runId: string }
  | { status: "approval_required"; runId: string; approvalId: string }
  | { status: "rejected" };

export interface BotTurnHooks {
  spawnSubagent?: (
    input: z.infer<typeof subagentInput>,
    signal: AbortSignal,
  ) => Promise<BotSubagentResult>;
  reserveUsage?(model: MeteredModel): Promise<UsageReservation>;
  mcpCatalog?(serverId: string | undefined, signal: AbortSignal): Promise<unknown>;
  mcpCall?(input: typeof mcpCall._output, signal: AbortSignal): Promise<unknown>;
  onEvent(event: BotRuntimeEvent): void | Promise<void>;
  /** Read-only. Return a workspace-scoped text excerpt, including authorized attachment excerpts. */
  workspaceContext(input: { query: string }, signal: AbortSignal): Promise<string>;
  /**
   * Use the Bot's default project and enforce its workspace membership and approval policy.
   * Deduplicate using the stable idempotency key, including across process restarts.
   */
  dispatchRun(
    input: { prompt: string; idempotencyKey: string },
    signal: AbortSignal,
  ): Promise<BotDispatchResult>;
}

export interface BotTurn {
  /** Submit a persisted user message at the next safe model boundary. */
  steer(text: string): boolean;
  result: Promise<{ text: string; dispatch?: BotDispatchResult }>;
}

export interface BotRuntime {
  start(input: BotTurnInput, hooks: BotTurnHooks): BotTurn;
}

export class BotRuntimeError extends Error {
  override name = "BotRuntimeError";

  constructor(
    readonly code:
      | "aborted"
      | "budget_exhausted"
      | "dispatch_failed"
      | "event_delivery_failed"
      | "spending_limit_reached"
      | "loop_limit_reached"
      | "provider_failed"
      | "timed_out",
    readonly dispatch?: BotDispatchResult,
  ) {
    super(code);
  }
}
