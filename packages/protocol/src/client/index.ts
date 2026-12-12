import { z } from "zod";
import {
  RunModeSchema,
  ReviewDigestSchema,
  ApprovalDecisionSchema,
  ApprovalScopeGrantSchema,
  EntityIdSchema,
  ExecutorModeSchema,
  IsoTimestampSchema,
  MergeStrategySchema,
  ModelSelectionModeSchema,
  PtyOwnerSchema,
  PtySignalSchema,
  Sha256HexSchema,
} from "../domain/index.js";

export const CLIENT_PROTOCOL_VERSION = 1 as const;

export const ClientKindSchema = z.enum(["local", "remote"]);
export type ClientKind = z.infer<typeof ClientKindSchema>;

export const CapabilitySchema = z.enum([
  "task:read",
  "task:create",
  "run:cancel",
  "run:steer",
  "approval:respond",
  "merge:execute",
  "checkpoint:restore",
  "file:upload",
  "pty:read",
  "pty:write",
]);
export type Capability = z.infer<typeof CapabilitySchema>;

export const HelloRequestSchema = z.object({
  protocolVersion: z.literal(CLIENT_PROTOCOL_VERSION),
  minSupportedVersion: z.number().int().positive(),
  clientKind: ClientKindSchema,
  clientName: z.string().min(1),
  clientVersion: z.string().min(1),
});
export type HelloRequest = z.infer<typeof HelloRequestSchema>;

export const HelloResponseSchema = z.object({
  protocolVersion: z.literal(CLIENT_PROTOCOL_VERSION),
  minSupportedVersion: z.number().int().positive(),
  hostId: EntityIdSchema,
  coreVersion: z.string().min(1),
  capabilities: z.array(CapabilitySchema),
});
export type HelloResponse = z.infer<typeof HelloResponseSchema>;

export const SteerModeSchema = z.enum(["queue", "interrupt"]);
export type SteerMode = z.infer<typeof SteerModeSchema>;

export const CommandBodySchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("task.create"),
    projectId: EntityIdSchema,
    prompt: z.string().min(1),
    attachmentIds: z.array(EntityIdSchema).optional(),
    modelProfile: z.string().min(1).optional(),
    modelSelectionMode: ModelSelectionModeSchema.optional(),
  }),
  z.object({
    type: z.literal("run.start"),
    mode: RunModeSchema.optional(),
    taskId: EntityIdSchema,
    executorMode: ExecutorModeSchema.optional(),
    modelProfile: z.string().min(1).optional(),
    modelSelectionMode: ModelSelectionModeSchema.optional(),
  }),
  z.object({
    type: z.literal("run.fork"),
    parentRunId: EntityIdSchema,
    checkpointId: EntityIdSchema,
    executorMode: ExecutorModeSchema.optional(),
    modelProfile: z.string().min(1).optional(),
    modelSelectionMode: ModelSelectionModeSchema.optional(),
  }),
  z.object({
    type: z.literal("run.cancel"),
    runId: EntityIdSchema,
    reason: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("run.steer"),
    runId: EntityIdSchema,
    message: z.string().min(1),
    mode: SteerModeSchema,
  }),
  z.object({
    type: z.literal("approval.respond"),
    approvalId: EntityIdSchema,
    decision: ApprovalDecisionSchema,
    digest: Sha256HexSchema,
    scopeGrant: ApprovalScopeGrantSchema.optional(),
    comment: z.string().optional(),
  }),
  z.object({ type: z.literal("check.run"), runId: EntityIdSchema, digest: ReviewDigestSchema }),
  z.object({
    type: z.literal("merge.execute"),
    digest: ReviewDigestSchema,
    runId: EntityIdSchema,
    strategy: MergeStrategySchema,
    expectedHeadSha: ReviewDigestSchema,
  }),
  z.object({
    type: z.literal("checkpoint.restore"),
    runId: EntityIdSchema,
    checkpointId: EntityIdSchema,
  }),
  z.object({
    type: z.literal("pty.open"),
    runId: EntityIdSchema.optional(),
    projectId: EntityIdSchema,
    owner: PtyOwnerSchema,
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    command: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    type: z.literal("pty.write"),
    ptyId: EntityIdSchema,
    dataBase64: z.string(),
  }),
  z.object({
    type: z.literal("pty.resize"),
    ptyId: EntityIdSchema,
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("pty.signal"),
    ptyId: EntityIdSchema,
    signal: PtySignalSchema,
  }),
  z.object({
    type: z.literal("pty.snapshot"),
    ptyId: EntityIdSchema,
  }),
  z.object({
    type: z.literal("pty.close"),
    ptyId: EntityIdSchema,
  }),
  z.object({
    type: z.literal("review.comment.add"),
    runId: EntityIdSchema,
    file: z.string().min(1),
    lineStart: z.number().int().positive(),
    lineEnd: z.number().int().positive(),
    hunkHash: z.string().min(1),
    body: z.string().min(1),
    steerRun: z.boolean().optional(),
    steerMode: SteerModeSchema.optional(),
  }),
  z.object({
    type: z.literal("review.comment.resolve"),
    commentId: EntityIdSchema,
  }),
]);
export type CommandBody = z.infer<typeof CommandBodySchema>;

export const CommandEnvelopeSchema = z.object({
  v: z.literal(CLIENT_PROTOCOL_VERSION),
  commandId: EntityIdSchema,
  clientKind: ClientKindSchema,
  deviceId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  nonce: z.string().min(8),
  expectedVersion: z.number().int().nonnegative().optional(),
  body: CommandBodySchema,
});
export type CommandEnvelope = z.infer<typeof CommandEnvelopeSchema>;

export const WorkspaceEntityTypeSchema = z.enum([
  "workspace",
  "project",
  "task",
  "run",
  "approval",
  "checkpoint",
  "artifact",
  "pty",
  "review_comment",
]);
export type WorkspaceEntityType = z.infer<typeof WorkspaceEntityTypeSchema>;

export const WorkspaceEventSchema = z.object({
  eventId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  workspaceSeq: z.number().int().positive(),
  at: IsoTimestampSchema,
  entityType: WorkspaceEntityTypeSchema,
  entityId: EntityIdSchema,
  kind: z.string().min(1),
  version: z.number().int().nonnegative(),
  payload: z.unknown(),
});
export type WorkspaceEvent = z.infer<typeof WorkspaceEventSchema>;

export const StreamChunkKindSchema = z.enum([
  "token.delta",
  "tool.call",
  "tool.result",
  "check.log",
  "pty.snapshot",
  "pty.data",
]);
export type StreamChunkKind = z.infer<typeof StreamChunkKindSchema>;

export const StreamChunkSchema = z.object({
  workspaceId: EntityIdSchema,
  runId: EntityIdSchema.optional(),
  streamId: z.string().min(1),
  streamSeq: z.number().int().positive(),
  at: IsoTimestampSchema,
  kind: StreamChunkKindSchema,
  payload: z.unknown(),
});
export type StreamChunk = z.infer<typeof StreamChunkSchema>;
