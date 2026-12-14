import { BotAttachmentSchema } from "./bot-studio.js";
export * from "./bot-studio.js";
import { z } from "zod";

export const PtyDimensionSchema = z.number().int().min(1).max(4096);
export const IsoTimestampSchema = z.string().min(1);
export const EntityIdSchema = z.string().min(1);
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const ProjectKindSchema = z.enum(["git", "directory"]);
export type ProjectKind = z.infer<typeof ProjectKindSchema>;

export const MergeStrategySchema = z.enum(["ff", "squash", "rebase", "keep_branch"]);
export type MergeStrategy = z.infer<typeof MergeStrategySchema>;

export const ExecutorModeSchema = z.enum(["api", "cli"]);
export type ExecutorMode = z.infer<typeof ExecutorModeSchema>;

export const ModelSelectionModeSchema = z.enum(["auto", "pinned", "fallback"]);
export type ModelSelectionMode = z.infer<typeof ModelSelectionModeSchema>;

export const RunStatusSchema = z.enum([
  "queued",
  "dispatching",
  "running",
  "awaiting_approval",
  "cancelling",
  "unknown",
  "interrupted",
  "succeeded",
  "failed",
  "cancelled",
  "merged",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const VALID_RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ["dispatching", "cancelling", "cancelled", "failed"],
  dispatching: ["running", "cancelling", "unknown", "interrupted", "failed"],
  running: ["awaiting_approval", "cancelling", "unknown", "interrupted", "succeeded", "failed"],
  awaiting_approval: ["running", "cancelling", "unknown", "interrupted", "failed"],
  cancelling: ["cancelled", "unknown", "interrupted", "failed", "succeeded"],
  unknown: ["running", "succeeded", "failed", "cancelled", "interrupted"],
  interrupted: ["queued", "cancelled", "failed"],
  succeeded: ["merged"],
  failed: [],
  cancelled: [],
  merged: [],
};

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return VALID_RUN_TRANSITIONS[from].includes(to);
}

export const WorkspaceSchema = z.object({
  id: EntityIdSchema,
  name: z.string().min(1),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  version: z.number().int().nonnegative(),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const ProjectSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  name: z.string().min(1),
  kind: ProjectKindSchema,
  rootPath: z.string().min(1),
  defaultBranch: z.string().min(1).optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  version: z.number().int().nonnegative(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const TaskSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  projectId: EntityIdSchema,
  prompt: z.string().min(1),
  modelProfile: z.string().min(1).optional(),
  modelSelectionMode: ModelSelectionModeSchema.optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  version: z.number().int().nonnegative(),
});
export type Task = z.infer<typeof TaskSchema>;

export const RunModeSchema = z.enum(["agent", "worktree_only"]);
export const ReviewDigestSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const CheckResultSchema = z.object({
  checkId: EntityIdSchema,
  digest: ReviewDigestSchema,
  status: z.enum(["running", "passed", "failed", "unconfigured"]),
});
export const BotEnvironmentSchema = z.enum(["local", "container", "remote"]);
export type BotEnvironment = z.infer<typeof BotEnvironmentSchema>;
export const RunSchema = z.object({
  environment: BotEnvironmentSchema.optional(),
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  taskId: EntityIdSchema,
  projectId: EntityIdSchema,
  executionId: EntityIdSchema,
  status: RunStatusSchema,
  executorMode: ExecutorModeSchema,
  mode: RunModeSchema.optional(),
  harnessState: z.enum(["idle", "claimed", "running", "finished"]).optional(),
  retryBlocked: z.boolean().optional(),
  lastCheck: CheckResultSchema.optional(),
  headSha: z.string().optional(),
  summary: z.string().optional(),
  modelProfile: z.string().min(1).optional(),
  modelSelectionMode: ModelSelectionModeSchema.optional(),
  resolvedProfileName: z.string().min(1).optional(),
  resolvedProvider: z.string().min(1).optional(),
  resolvedModelId: z.string().min(1).optional(),
  parentRunId: EntityIdSchema.nullable(),
  forkFromCheckpointId: EntityIdSchema.nullable(),
  baseSha: z.string().min(1).optional(),
  worktreePath: z.string().min(1).optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  version: z.number().int().nonnegative(),
});
export type Run = z.infer<typeof RunSchema>;

export const ApprovalDecisionSchema = z.enum(["allow", "deny"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalScopeGrantSchema = z.enum(["once", "run"]);
export type ApprovalScopeGrant = z.infer<typeof ApprovalScopeGrantSchema>;

export const ApprovalStatusSchema = z.enum(["pending", "allowed", "denied", "expired"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  runId: EntityIdSchema,
  executionId: EntityIdSchema,
  actionKind: z.string().min(1),
  summary: z.string().min(1),
  digest: Sha256HexSchema,
  status: ApprovalStatusSchema,
  expiresAt: IsoTimestampSchema,
  createdAt: IsoTimestampSchema,
  resolvedAt: IsoTimestampSchema.optional(),
  version: z.number().int().nonnegative(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const CheckpointSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  runId: EntityIdSchema,
  commitSha: z.string().min(1),
  label: z.string().min(1),
  createdAt: IsoTimestampSchema,
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

export const ArtifactSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  runId: EntityIdSchema.optional(),
  mimeType: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  sha256: Sha256HexSchema,
  createdAt: IsoTimestampSchema,
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const PtyOwnerSchema = z.enum(["agent", "human"]);
export type PtyOwner = z.infer<typeof PtyOwnerSchema>;

export const PtySignalSchema = z.enum(["SIGINT", "SIGTERM", "SIGKILL"]);
export type PtySignal = z.infer<typeof PtySignalSchema>;

export const PtySessionSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  runId: EntityIdSchema.optional(),
  owner: PtyOwnerSchema,
  cols: PtyDimensionSchema,
  rows: PtyDimensionSchema,
  cwd: z.string().min(1),
  active: z.boolean(),
  createdAt: IsoTimestampSchema,
});
export type PtySession = z.infer<typeof PtySessionSchema>;

export const ReviewCommentStatusSchema = z.enum(["open", "resolved"]);
export type ReviewCommentStatus = z.infer<typeof ReviewCommentStatusSchema>;

export const ReviewCommentSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  runId: EntityIdSchema,
  file: z.string().min(1),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive(),
  hunkHash: z.string().min(1),
  body: z.string().min(1),
  status: ReviewCommentStatusSchema,
  authorDeviceId: EntityIdSchema,
  createdAt: IsoTimestampSchema,
  resolvedAt: IsoTimestampSchema.optional(),
  version: z.number().int().nonnegative(),
});
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

export const CommandErrorCodeSchema = z.enum([
  "UNAUTHORIZED_SCOPE",
  "DEVICE_REVOKED",
  "COMMAND_EXPIRED",
  "REPLAY_DETECTED",
  "ALREADY_DECIDED",
  "DIGEST_MISMATCH",
  "STALE_VERSION",
  "HOST_OFFLINE",
  "UNKNOWN_OUTCOME",
]);
export type CommandErrorCode = z.infer<typeof CommandErrorCodeSchema>;

export const BotAccessSchema = z.enum(["read", "write"]);
export const BotFolderSchema = ProjectSchema.extend({ access: BotAccessSchema });
export type BotFolder = z.infer<typeof BotFolderSchema>;
const BotSettingsSchema = z.object({
  name: z.string().trim().min(1).max(72),
  avatar: z.string().trim().max(16),
  instructions: z.string().trim().max(4000),
  modelProfile: z.string().trim().min(1).max(120),
  skills: z.array(z.string().trim().min(1).max(128)).max(64),
  environment: BotEnvironmentSchema,
});
export const BotConfigSchema = BotSettingsSchema.partial().required({ name: true });
export type BotConfig = z.infer<typeof BotConfigSchema>;
export * from "./bot-library.js";
export * from "./bot-workbench.js";
export * from "./bot-automations.js";
export * from "./bot-knowledge.js";
export * from "./bot-jobs.js";
export const BotSchema = BotSettingsSchema.extend({
  disabled: z.boolean().optional(),
  workspaceId: EntityIdSchema,
  folders: z.array(BotFolderSchema),
  id: EntityIdSchema,
  memory: z.string().max(4000),
  createdAt: IsoTimestampSchema,
});
export type Bot = z.infer<typeof BotSchema>;

export const BotScopeSchema = z.object({ workspaceId: EntityIdSchema, botId: EntityIdSchema });
export const BotChatLocaleSchema = z.enum(["en", "zh-CN", "zh-TW", "es", "ar", "ja", "ko"]);
export type BotChatLocale = z.infer<typeof BotChatLocaleSchema>;
export const BotQuestionSchema = BotScopeSchema.extend({
  uiLocale: BotChatLocaleSchema.optional(),
  modelProfile: BotSettingsSchema.shape.modelProfile.optional(),
  modelRevision: Sha256HexSchema.optional(),
  fallback: z
    .object({
      modelProfile: BotSettingsSchema.shape.modelProfile,
      modelRevision: Sha256HexSchema,
    })
    .optional(),
  contextDigest: Sha256HexSchema.optional(),
  attachments: z.array(BotAttachmentSchema).min(1).max(3).optional(),
  autoRoute: z.boolean().optional(),
  smartSearch: z.boolean().optional(),
  projectIds: z.array(EntityIdSchema).max(32).optional(),
  requestId: z.string().uuid(),
  threadId: EntityIdSchema.optional(),
  question: z.string().trim().min(1).max(8000),
  search: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\r\n\0]+$/)
    .optional(),
});
export type BotQuestion = z.infer<typeof BotQuestionSchema>;
export const BotTurnSchema = BotQuestionSchema.omit({
  uiLocale: true,
  attachments: true,
  modelProfile: true,
  modelRevision: true,
  contextDigest: true,
  fallback: true,
}).extend({
  attachmentDigest: Sha256HexSchema.optional(),
  answeredBy: z.string().optional(),
  initiatedBy: z.enum(["automation", "job"]).optional(),
  id: EntityIdSchema,
  threadId: EntityIdSchema,
  answer: z.string().min(1),
  references: z.array(
    z.object({
      projectId: EntityIdSchema,
      projectName: z.string(),
      path: z.string(),
      line: z.number().int().positive(),
      revision: z.string(),
    }),
  ),
  createdAt: IsoTimestampSchema,
  runId: EntityIdSchema.nullable(),
});
export type BotTurn = z.infer<typeof BotTurnSchema>;
// Run state is projected on read. The durable conversation stores only the association.
export const BotHistoryEntrySchema = BotTurnSchema.extend({
  run: RunSchema.pick({
    projectId: true,
    environment: true,
    id: true,
    status: true,
    version: true,
    updatedAt: true,
    summary: true,
    lastCheck: true,
  }).optional(),
});
export type BotHistoryEntry = z.infer<typeof BotHistoryEntrySchema>;
export const BotThreadSchema = BotScopeSchema.extend({
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  threadId: EntityIdSchema,
  title: z.string(),
  updatedAt: IsoTimestampSchema,
});
export type BotThread = z.infer<typeof BotThreadSchema>;

export * from "./bot-plans.js";
export * from "./bot-mcp.js";

export * from "./assistant.js";
export * from "./bot-workflows.js";
export type * from "./storage.js";
