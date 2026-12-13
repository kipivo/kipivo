import { z } from "zod";

const id = z.string().min(1).max(160);
const positive = z.number().int().positive();
const scope = z.object({ workspaceId: id, botId: id });
const fileName = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine((v) => !/[\\/]/u.test(v));
export const BotAttachmentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("document"),
    name: fileName,
    text: z.string().trim().min(1).max(24000),
  }),
  z.object({
    kind: z.literal("image"),
    name: fileName,
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    data: z.string().min(8).max(2_800_000).base64(),
  }),
]);
export type BotAttachment = z.infer<typeof BotAttachmentSchema>;
export const BotUsagePolicySchema = z.object({
  revision: z.number().int().nonnegative(),
  dailyTokens: positive.max(1_000_000_000).nullable(),
  dailyUsd: z.number().positive().max(100000).nullable(),
  lightProfile: id.nullable(),
  rates: z
    .array(
      z.object({
        profile: id,
        input: z.number().nonnegative().max(100000),
        output: z.number().nonnegative().max(100000),
      }),
    )
    .max(100),
});
export type BotUsagePolicy = z.infer<typeof BotUsagePolicySchema>;
export const BotUsageRowSchema = z.object({
  day: z.string(),
  profile: id,
  model: z.string(),
  projectId: id.nullable(),
  kind: z.enum(["chat", "run"]),
  requests: positive,
  input: z.number(),
  output: z.number(),
  estimated: z.number(),
  unpriced: z.number(),
  usd: z.number(),
});
export type BotUsageRow = z.infer<typeof BotUsageRowSchema>;
export const BotUsageSchema = z.object({
  today: z.string(),
  profileRevision: z.string().length(64),
  staleProfiles: z.array(id),
  profiles: z.array(
    z.object({
      name: id,
      provider: z.string(),
      modelId: z.string(),
      baseUrl: z.string().optional(),
      hasApiKey: z.boolean(),
    }),
  ),
  policy: BotUsagePolicySchema,
  rows: z.array(BotUsageRowSchema),
});
export type BotUsage = z.infer<typeof BotUsageSchema>;
export const BotSummarySchema = z.object({
  count: z.number().int().nonnegative(),
  notes: z.array(
    z.object({ turnId: id, question: z.string(), answer: z.string(), runId: id.nullable() }),
  ),
});
export type BotSummary = z.infer<typeof BotSummarySchema>;
export const BotGuideSchema = z.object({
  id,
  projectId: id,
  sourceRunId: id,
  version: positive,
  title: z.string().trim().min(1).max(72),
  body: z.string().trim().min(1).max(1024),
  enabled: z.boolean(),
});
export type BotGuide = z.infer<typeof BotGuideSchema>;
export const BotGuideSaveSchema = scope.extend({
  ...BotGuideSchema.omit({ id: true, version: true }).shape,
  edit: z.object({ id, version: positive }).optional(),
  confirm: z.literal(true),
});
export type BotGuideSave = z.infer<typeof BotGuideSaveSchema>;
export const BotFollowUpSchema = z.object({
  kind: z.enum(["goal", "check", "approval"]),
  id,
  updatedAt: z.string(),
});

export const BotConsultPreviewSchema = scope.extend({
  threadId: id.optional(),
  projectIds: z.array(id).max(32),
  question: z.string().trim().min(1).max(8000),
});
export const BotConsultContextSchema = z.object({
  digest: z.string().length(64),
  question: z.string(),
  summary: BotSummarySchema,
  memories: z.array(
    z.object({ id, version: positive, text: z.string(), projectId: id.nullable() }),
  ),
});
export type BotConsultContext = z.infer<typeof BotConsultContextSchema>;
export const BotConsultSchema = BotConsultPreviewSchema.extend({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  requestId: z.string().uuid(),
  summary: z.boolean(),
  memoryIds: z.array(id).max(16),
  models: z
    .array(z.object({ profileName: id, modelRevision: z.string().regex(/^[a-f0-9]{64}$/) }))
    .min(1)
    .max(3),
  confirm: z.literal(true),
});
export type BotConsult = z.infer<typeof BotConsultSchema>;
