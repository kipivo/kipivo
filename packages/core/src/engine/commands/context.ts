import type { CommandEnvelope } from "@kipivo/protocol/client";
import type { Bot } from "@kipivo/protocol/domain";
import type { ApprovalCoordinator } from "../approval-coordinator.js";
import type { CommandResult, EngineContext, TxSideEffects } from "../types.js";

export interface CommandParams {
  ctx: EngineContext;
  approvals: ApprovalCoordinator;
  envelope: CommandEnvelope;
  nowMs: number;
  nowIso: string;
  txOut: TxSideEffects;
  saveReceipt: (res: CommandResult) => CommandResult;
}
export interface CommandContext extends CommandParams {
  bot: Bot | undefined;
  denied: CommandResult;
}
export type Body<K extends CommandEnvelope["body"]["type"]> = Extract<
  CommandEnvelope["body"],
  { type: K }
>;
