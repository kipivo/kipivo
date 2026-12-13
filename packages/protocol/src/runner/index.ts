import { z } from "zod";
import {
  BotEnvironmentSchema,
  ReviewDigestSchema,
  ApprovalDecisionSchema,
  PtyDimensionSchema,
  EntityIdSchema,
  ExecutorModeSchema,
  IsoTimestampSchema,
  MergeStrategySchema,
  ProjectKindSchema,
  PtyOwnerSchema,
  PtySignalSchema,
  Sha256HexSchema,
} from "../domain/index.js";

export const RUNNER_PROTOCOL_VERSION = 1 as const;

export const RunnerCapabilitySchema = z.enum([
  "worktree",
  "directory",
  "checks",
  "merge",
  "checkpoint",
  "pty",
  "cli_adapter",
  "bot_sandbox",
]);
export type RunnerCapability = z.infer<typeof RunnerCapabilitySchema>;

export const CoreToRunnerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("execution.start"),
    executionId: EntityIdSchema,
    workspaceId: EntityIdSchema,
    runId: EntityIdSchema,
    projectKind: ProjectKindSchema,
    rootPath: z.string().min(1),
    baseSha: z.string().min(1).optional(),
    environment: BotEnvironmentSchema.optional(),
    executorMode: ExecutorModeSchema,
    command: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    type: z.literal("execution.release"),
    executionId: EntityIdSchema,
  }),
  z.object({
    type: z.literal("execution.cancel"),
    executionId: EntityIdSchema,
    reason: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("approval.resolved"),
    executionId: EntityIdSchema,
    approvalId: EntityIdSchema,
    decision: ApprovalDecisionSchema,
    digest: Sha256HexSchema,
  }),
  z.object({
    type: z.literal("tool.exec"),
    executionId: EntityIdSchema,
    callId: EntityIdSchema,
    toolName: z.string().min(1),
    argumentsJson: z.string(),
    timeoutMs: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal("check.run"),
    digest: ReviewDigestSchema,
    executionId: EntityIdSchema,
    checkId: EntityIdSchema,
    baseSha: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("merge.execute"),
    digest: ReviewDigestSchema,
    executionId: EntityIdSchema,
    strategy: MergeStrategySchema,
    expectedHeadSha: z.string().min(1),
  }),
  z.object({
    type: z.literal("checkpoint.restore"),
    restoreId: EntityIdSchema,
    executionId: EntityIdSchema,
    checkpointId: EntityIdSchema,
    commitSha: z.string().min(1),
  }),
  z.object({
    type: z.literal("pty.open"),
    ptyId: EntityIdSchema,
    executionId: EntityIdSchema.optional(),
    owner: PtyOwnerSchema,
    cwd: z.string().min(1),
    cols: PtyDimensionSchema,
    rows: PtyDimensionSchema,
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
    cols: PtyDimensionSchema,
    rows: PtyDimensionSchema,
  }),
  z.object({
    type: z.literal("pty.signal"),
    ptyId: EntityIdSchema,
    signal: PtySignalSchema,
  }),
  z.object({
    type: z.literal("pty.snapshot.request"),
    ptyId: EntityIdSchema,
  }),
  z.object({
    type: z.literal("pty.close"),
    ptyId: EntityIdSchema,
  }),
  z.object({
    type: z.literal("execution.reconcile"),
    executionIds: z.array(EntityIdSchema),
    // Present only on the new controller's authoritative inventory.
    inventory: z.object({ ptyIds: z.array(EntityIdSchema) }).optional(),
    workspaces: z
      .array(
        z.object({
          executionId: EntityIdSchema,
          rootPath: z.string().min(1),
          worktreePath: z.string().min(1),
          baseSha: z.string().min(1).optional(),
          environment: BotEnvironmentSchema.optional(),
          resume: z.boolean(),
        }),
      )
      .optional(),
  }),
  z.object({
    type: z.literal("runner.shutdown"),
    reason: z.string().min(1),
    gracePeriodMs: z.number().int().nonnegative(),
  }),
]);
export type CoreToRunnerMessage = z.infer<typeof CoreToRunnerMessageSchema>;

export const ReconcileExecutionStateSchema = z.enum([
  "running",
  "awaiting_approval",
  "completed",
  "unknown",
]);
export type ReconcileExecutionState = z.infer<typeof ReconcileExecutionStateSchema>;

export const RunnerExecutionOutcomeSchema = z.enum(["succeeded", "failed", "cancelled"]);
export type RunnerExecutionOutcome = z.infer<typeof RunnerExecutionOutcomeSchema>;

export const RunnerToCoreMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("runner.hello"),
    protocolVersion: z.literal(RUNNER_PROTOCOL_VERSION),
    minSupportedVersion: z.number().int().positive(),
    runnerId: EntityIdSchema,
    runnerVersion: z.string().min(1),
    maxConcurrency: z.number().int().min(1).max(64),
    capabilities: z.array(RunnerCapabilitySchema),
  }),
  z.object({
    type: z.literal("execution.accepted"),
    baseSha: z.string().min(1).optional(),
    executionId: EntityIdSchema,
    worktreePath: z.string().min(1),
    acceptedAt: IsoTimestampSchema,
  }),
  z.object({
    type: z.literal("execution.event"),
    executionId: EntityIdSchema,
    spoolSeq: z.number().int().positive(),
    at: IsoTimestampSchema,
    kind: z.string().min(1),
    payloadJson: z.string(),
  }),
  z.object({
    type: z.literal("checkpoint.created"),
    executionId: EntityIdSchema,
    callId: EntityIdSchema,
    commitSha: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  }),
  z.object({
    type: z.literal("checkpoint.restored"),
    executionId: EntityIdSchema,
    restoreId: EntityIdSchema,
    checkpointId: EntityIdSchema,
    ok: z.boolean(),
  }),
  z.object({
    type: z.literal("tool.result"),
    executionId: EntityIdSchema,
    callId: EntityIdSchema,
    ok: z.boolean(),
    outputJson: z.string(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("approval.requested"),
    executionId: EntityIdSchema,
    approvalId: EntityIdSchema,
    actionKind: z.string().min(1),
    summary: z.string().min(1),
    digest: Sha256HexSchema,
  }),
  z.object({
    type: z.literal("execution.completed"),
    executionId: EntityIdSchema,
    outcome: RunnerExecutionOutcomeSchema,
    headSha: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
    completedAt: IsoTimestampSchema,
  }),
  z.object({
    type: z.literal("execution.reconcile.result"),
    activeCheckIds: z.array(EntityIdSchema).optional(),
    entries: z.array(
      z.object({
        executionId: EntityIdSchema,
        state: ReconcileExecutionStateSchema,
        lastSpoolSeq: z.number().int().nonnegative(),
      }),
    ),
  }),
  z.object({
    type: z.literal("pty.snapshot"),
    ptyId: EntityIdSchema,
    cols: PtyDimensionSchema,
    rows: PtyDimensionSchema,
    cursorRow: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
    screenText: z.string(),
    seq: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("pty.data"),
    ptyId: EntityIdSchema,
    seq: z.number().int().positive(),
    dataBase64: z.string(),
  }),
  z.object({
    type: z.literal("pty.exited"),
    ptyId: EntityIdSchema,
    exitCode: z.number().int().nullable(),
    signal: PtySignalSchema.optional(),
  }),
]);
export type RunnerToCoreMessage = z.infer<typeof RunnerToCoreMessageSchema>;

export const CORE_TO_RUNNER_TYPES = CoreToRunnerMessageSchema.options.map(
  (opt) => opt.shape.type.value,
);

export const RUNNER_TO_CORE_TYPES = RunnerToCoreMessageSchema.options.map(
  (opt) => opt.shape.type.value,
);

// Local socket framing. Direct diagnostic stdio uses the inner messages only.
export const RunnerRequestSchema = z.discriminatedUnion("frame", [
  z.object({
    frame: z.literal("request"),
    requestId: EntityIdSchema,
    message: CoreToRunnerMessageSchema,
  }),
  z.object({ frame: z.literal("confirm"), seq: z.number().int().positive() }),
]);
export const RunnerFrameSchema = z.discriminatedUnion("frame", [
  z.object({ frame: z.literal("received"), requestId: EntityIdSchema }),
  z.object({
    frame: z.literal("event"),
    seq: z.number().int().nonnegative(),
    message: RunnerToCoreMessageSchema,
  }),
]);
export type RunnerRequest = z.infer<typeof RunnerRequestSchema>;
export function exportRunnerJsonSchemas() {
  return {
    coreToRunner: z.toJSONSchema(CoreToRunnerMessageSchema),
    runnerToCore: z.toJSONSchema(RunnerToCoreMessageSchema),
    request: z.toJSONSchema(RunnerRequestSchema),
    frame: z.toJSONSchema(RunnerFrameSchema),
  };
}
