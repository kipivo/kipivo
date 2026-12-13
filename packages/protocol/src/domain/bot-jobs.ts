import { z } from "zod";

const id = z.string().trim().min(1).max(160);
const stepKey = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const prompt = z.string().trim().min(1).max(7000);
export const BotJobStepInputSchema = z.object({
  id: stepKey,
  kind: z.enum(["run", "review"]),
  botId: id,
  projectId: id.optional(),
  prompt,
  dependsOn: z.array(stepKey).max(24),
  includeChecks: z.boolean().optional(),
});
export type BotJobStepInput = z.infer<typeof BotJobStepInputSchema>;
export const BotJobInputSchema = z.object({
  workspaceId: id,
  botId: id,
  threadId: id.optional(),
  title: z.string().trim().min(1).max(120),
  doneWhen: z.string().trim().min(1).max(1500),
  reviewAt: z.string().datetime({ offset: true }).nullable(),
  parallelism: z.number().int().min(1).max(4),
  steps: z.array(BotJobStepInputSchema).min(1).max(24),
});
export type BotJobInput = z.infer<typeof BotJobInputSchema>;
const outcome = z.enum([
  "queued",
  "dispatching",
  "running",
  "awaiting_approval",
  "review_ready",
  "succeeded",
  "failed",
  "uncertain",
  "cancelled",
  "accepted",
]);
const evidence = z.object({
  turnId: id.optional(),
  runId: id.optional(),
  threadId: id.optional(),
  at: z.string(),
  status: outcome,
});
export const BotJobStepSchema = BotJobStepInputSchema.extend({
  botName: z.string(),
  workspaceId: id,
  folder: z.string().optional(),
  environment: z.enum(["local", "container", "remote"]),
  modelProfile: z.string(),
  provider: z.string(),
  modelId: z.string(),
  endpoint: z.string().optional(),
  fingerprint: z.string(),
  status: outcome,
  reason: z
    .enum([
      "target_changed",
      "dispatch_failed",
      "run_failed",
      "interrupted",
      "check_failed",
      "review_failed",
      "run_cancelled",
      "rejected",
      "unknown",
    ])
    .nullable(),
  turnId: id.optional(),
  runId: id.optional(),
  threadId: id.optional(),
  requestId: id.optional(),
  retryBlocked: z.boolean(),
  attempts: z.array(evidence),
  check: z.enum(["passed", "failed", "running", "unconfigured"]).optional(),
  merged: z.boolean(),
});
export type BotJobStep = z.infer<typeof BotJobStepSchema>;
export const BotJobStatusSchema = z.enum([
  "draft",
  "active",
  "paused",
  "blocked",
  "verifying",
  "completed",
  "cancelled",
]);
export const BotJobSchema = BotJobInputSchema.extend({
  id,
  version: z.number().int().positive(),
  status: BotJobStatusSchema,
  digest: z.string(),
  planningDigest: z.string().optional(),
  notes: z.array(z.object({ at: z.string(), stepId: stepKey.optional(), note: z.string() })),
  createdAt: z.string(),
  updatedAt: z.string(),
  steps: z.array(BotJobStepSchema),
  events: z.array(
    z.object({
      at: z.string(),
      stepId: stepKey.optional(),
      state: z.enum([
        ...outcome.options,
        ...BotJobStatusSchema.options,
        "review_due",
        "replanned",
        "scope_paused",
      ]),
    }),
  ),
});
export type BotJob = z.infer<typeof BotJobSchema>;
export const BotJobActionSchema = z.object({
  workspaceId: id,
  botId: id,
  id,
  version: z.number().int().positive(),
  action: z.enum(["start", "pause", "resume", "cancel", "retry", "accept", "complete", "refresh"]),
  stepId: stepKey.optional(),
  confirmDigest: z.string().optional(),
  note: z.string().trim().min(1).max(1000).optional(),
});
export type BotJobAction = z.infer<typeof BotJobActionSchema>;

export const BotJobSuggestionSchema = BotJobInputSchema.pick({
  workspaceId: true,
  botId: true,
  title: true,
  doneWhen: true,
}).extend({
  modelProfile: id,
  confirm: z.literal(true),
  requestId: z.string().uuid(),
});
export type BotJobSuggestion = z.infer<typeof BotJobSuggestionSchema>;

export const BotJobPlanSchema = BotJobSuggestionSchema.extend({
  projectId: id.optional(),
  threadId: id.optional(),
  parallelism: BotJobInputSchema.shape.parallelism,
  reviewAt: BotJobInputSchema.shape.reviewAt,
});
export type BotJobPlan = z.infer<typeof BotJobPlanSchema>;
export const BotJobRevisionSchema = BotJobInputSchema.pick({
  workspaceId: true,
  botId: true,
  parallelism: true,
  reviewAt: true,
}).extend({
  id,
  version: z.number().int().positive(),
  confirmDigest: z.string().min(1),
  steps: z.array(BotJobStepInputSchema).max(24),
});
export type BotJobRevision = z.infer<typeof BotJobRevisionSchema>;
