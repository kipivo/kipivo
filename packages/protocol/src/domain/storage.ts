import type { ApprovalStatus, PtySession, Run } from "./index.js";
import type { CoreToRunnerMessage } from "../runner/index.js";

// Only fields that the run state transition is allowed to change.
export type RunStatePatch = Pick<Run, "status" | "updatedAt"> &
  Partial<
    Pick<
      Run,
      | "harnessState"
      | "retryBlocked"
      | "lastCheck"
      | "headSha"
      | "summary"
      | "worktreePath"
      | "baseSha"
      | "resolvedProfileName"
      | "resolvedProvider"
      | "resolvedModelId"
    >
  >;

export interface UpdateRunStateInput {
  id: string;
  expectedVersion: number;
  patch: RunStatePatch;
}

export interface UpdatePtySessionInput {
  id: string;
  patch: Partial<Pick<PtySession, "cols" | "rows" | "active">>;
}

export interface ResolveReviewCommentInput {
  id: string;
  expectedVersion: number;
  resolvedAt: string;
}

export interface ResolveApprovalInput {
  id: string;
  expectedVersion: number;
  status: Exclude<ApprovalStatus, "pending">;
  resolvedAt: string;
}

export interface WorkspaceEventKey {
  workspaceId: string;
  eventId: string;
  entityId: string;
}

export interface WorkspaceEventQuery {
  workspaceId: string;
  afterSeq: number;
  limit?: number;
}

export interface CommandReceiptRecord {
  commandId: string;
  workspaceId: string;
  deviceId: string;
  nonce: string;
  commandType: string;
  resultJson: string;
  createdAt: string;
}
export type DeviceNonce = Pick<CommandReceiptRecord, "deviceId" | "nonce">;

export interface EnqueueOutboxInput {
  dedupeKey: string;
  kind: "runner.send";
  payload: CoreToRunnerMessage;
  nowIso: string;
}

export interface OutboxRecord {
  id: number;
  dedupeKey: string;
  kind: string;
  payloadJson: string;
  status: "pending" | "dispatched" | "acked" | "failed";
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface MarkOutboxStatusInput {
  id: number;
  status: OutboxRecord["status"];
  nowIso: string;
}
