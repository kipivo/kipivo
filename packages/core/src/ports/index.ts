import type { StreamChunk, WorkspaceEvent } from "@kipivo/protocol/client";
import type {
  Approval,
  ApprovalStatus,
  Checkpoint,
  ModelSelectionMode,
  Bot,
  Project,
  PtySession,
  ReviewComment,
  Run,
  RunStatus,
  Task,
  Workspace,
} from "@kipivo/protocol/domain";
import type { CoreToRunnerMessage, RunnerToCoreMessage } from "@kipivo/protocol/runner";
import type { SkillDocument } from "../skills/index.js";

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

export interface CommandReceiptPortRecord {
  commandId: string;
  workspaceId: string;
  deviceId: string;
  nonce: string;
  commandType: string;
  resultJson: string;
  createdAt: string;
}

export interface OutboxPortRecord {
  id: number;
  dedupeKey: string;
  kind: string;
  payloadJson: string;
  status: "pending" | "dispatched" | "acked" | "failed";
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoragePort {
  getWorkspaceBot(workspaceId: string): Bot | undefined;
  runInTransaction<T>(fn: () => T): T;
  insertWorkspace(ws: Workspace): void;
  getWorkspace(id: string): Workspace | null;
  listWorkspaces(): Workspace[];
  insertProject(project: Project): void;
  getProject(id: string): Project | null;
  listProjects(workspaceId: string): Project[];
  insertTask(task: Task): void;
  getTask(id: string): Task | null;
  insertRun(run: Run): void;
  getRun(id: string): Run | null;
  getRunByExecutionId(executionId: string): Run | null;
  listRunsByStatuses(statuses: readonly RunStatus[]): Run[];
  updateRunState(
    id: string,
    expectedVersion: number,
    patch: {
      status: RunStatus;
      harnessState?: Run["harnessState"];
      retryBlocked?: boolean;
      lastCheck?: Run["lastCheck"];
      headSha?: string;
      summary?: string;
      worktreePath?: string;
      baseSha?: string;
      resolvedProfileName?: string;
      resolvedProvider?: string;
      resolvedModelId?: string;
      updatedAt: string;
    },
  ): Run | null;
  insertApproval(approval: Approval): void;
  listApprovals(workspaceId: string): Approval[];
  getApproval(id: string): Approval | null;
  resolveApproval(
    id: string,
    expectedVersion: number,
    status: ApprovalStatus,
    resolvedAt: string,
  ): Approval | null;
  insertCheckpoint(checkpoint: Checkpoint): void;
  getCheckpoint(id: string): Checkpoint | null;
  insertPtySession(pty: PtySession): void;
  listActivePtyIds(): string[];
  hasWorkspaceEvent(workspaceId: string, eventId: string, entityId: string): boolean;
  getPtySession(id: string): PtySession | null;
  updatePtySession(id: string, patch: { cols?: number; rows?: number; active?: boolean }): void;
  insertReviewComment(comment: ReviewComment): void;
  getReviewComment(id: string): ReviewComment | null;
  listReviewComments(runId: string): ReviewComment[];
  resolveReviewComment(
    id: string,
    expectedVersion: number,
    resolvedAt: string,
  ): ReviewComment | null;
  getCommandReceipt(commandId: string): CommandReceiptPortRecord | null;
  hasDeviceNonce(deviceId: string, nonce: string): boolean;
  insertCommandReceipt(receipt: CommandReceiptPortRecord): void;
  appendWorkspaceEvent(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent;
  listWorkspaceEventsAfter(workspaceId: string, afterSeq: number, limit?: number): WorkspaceEvent[];
  enqueueOutbox(dedupeKey: string, kind: string, payload: unknown, nowIso: string): void;
  listPendingOutbox(limit?: number): OutboxPortRecord[];
  markOutboxStatus(id: number, status: OutboxPortRecord["status"], nowIso: string): void;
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
