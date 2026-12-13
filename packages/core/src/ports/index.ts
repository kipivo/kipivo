import type { StreamChunk } from "@kipivo/protocol/client";
import type { ModelSelectionMode, Project, Run, Task } from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage, RunnerToCoreMessage } from "@kipivo/protocol/runner";
import type { SkillDocument } from "../skills/index.js";

export type * from "./storage.js";

export interface ClockPort {
  schedule(delayMs: number, callback: () => void): () => void;
  nowMs(): number;
  nowIso(): string;
}

export interface IdGeneratorPort {
  next(prefix: string): string;
}

export interface HashPort {
  sha256Hex(input: string): string;
}

export interface RunnerPort {
  send(message: CoreToRunnerMessage, operationId?: string): Promise<void>;
  onMessage(handler: (message: RunnerToCoreMessage) => void): () => void;
  onDisconnect?(handler: (reason: string) => void): () => void;
}

export interface HarnessToolRequest {
  toolName: string;
  arguments: Record<string, unknown>;
  targetPath?: string;
}

export interface HarnessToolResponse {
  ok: boolean;
  outputJson: string;
}

export interface HarnessRunContext {
  run: Run;
  task: Task;
  project: Project;
  skills: readonly SkillDocument[];
  signal: AbortSignal;
  modelProfile?: string;
  modelSelectionMode?: ModelSelectionMode;
  executeTool: (request: HarnessToolRequest) => Promise<HarnessToolResponse>;
  canRetry?: () => boolean;
  reportModel?: (profile: string, provider: string, modelId: string) => void;
  emitStreamChunk: (kind: StreamChunk["kind"], payload: unknown) => void;
}

export interface HarnessRunResult {
  summary: string;
  headSha?: string;
  resolvedProfileName?: string;
  resolvedProvider?: string;
  resolvedModelId?: string;
}

export interface HarnessAdapterPort {
  steerRun?(runId: string, message: string, mode: "queue" | "interrupt"): boolean;
  readonly name: string;
  runSession(ctx: HarnessRunContext): Promise<HarnessRunResult>;
}
