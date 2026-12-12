import type { BotFolderPort } from "../ports/bot.js";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import type { CommandErrorCode } from "@kipivo/protocol/domain";
import type { PolicyEngine } from "../policy/index.js";
import type {
  ClockPort,
  HarnessAdapterPort,
  HarnessToolResponse,
  HashPort,
  IdGeneratorPort,
  RunnerPort,
  StoragePort,
} from "../ports/index.js";
import type { SkillRegistry } from "../skills/index.js";

export type CommandResult =
  | {
      ok: true;
      commandId: string;
      replayed: boolean;
      workspaceSeq: number;
      data: Record<string, unknown>;
    }
  | {
      ok: false;
      commandId: string;
      code: CommandErrorCode;
      message: string;
    };

export interface CoreEngineDeps {
  botFolders?: BotFolderPort;
  storage: StoragePort;
  runner: RunnerPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  hash: HashPort;
  policy?: PolicyEngine;
  skills?: SkillRegistry;
  harness?: HarnessAdapterPort;
  onRunClaimed?: (id: string) => void;
  approvalTtlMs?: number;
  toolTimeoutMs?: number;
}

export interface PendingApprovalWaiter {
  filePreview?: import("./file-preview.js").FilePreview;
  targetPath?: string;
  resolve: (decision: "allow" | "deny") => void;
  actionKind: string;
  arguments: Record<string, unknown>;
  runId: string;
}

export interface PendingToolWaiter {
  runId: string;
  resolve: (result: HarnessToolResponse) => void;
  cleanup: () => void;
}

export interface TxSideEffects {
  emittedEvent: WorkspaceEvent | null;
  extraEmittedEvents: WorkspaceEvent[];
  cancelledRunId: string | null;
  cancelledReason: string | null;
  resolvedApprovalSignal: {
    approvalId: string;
    decision: "allow" | "deny";
    scopeGrant?: "once" | "run";
  } | null;
}

export interface EngineContext {
  readonly botFolders?: BotFolderPort;
  readonly storage: StoragePort;
  readonly runner: RunnerPort;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
  readonly hash: HashPort;
  readonly policy: PolicyEngine;
  readonly skills: SkillRegistry;
  readonly harness?: HarnessAdapterPort;
  readonly onRunClaimed?: (id: string) => void;
  readonly approvalTtlMs: number;
  readonly toolTimeoutMs: number;
}
