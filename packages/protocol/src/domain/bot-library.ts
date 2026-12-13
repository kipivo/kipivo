import { z } from "zod";

const id = z.string().min(1);
const scope = z.object({ workspaceId: id, botId: id });
// Local navigation deliberately omits prompts, command arguments, absolute paths and memory.
export const BotQuickAccessSchema = z.object({
  chats: z.array(
    z.object({
      ...scope.shape,
      botName: z.string(),
      modelProfile: z.string(),
      folders: z.array(z.string()),
    }),
  ),
  runs: z.array(
    z.object({
      ...scope.shape,
      botName: z.string(),
      runId: id,
      projectId: id,
      projectName: z.string(),
      status: z.enum([
        "queued",
        "dispatching",
        "running",
        "awaiting_approval",
        "cancelling",
        "unknown",
        "checking",
      ]),
      expiresAt: z.string().nullable(),
    }),
  ),
});
export type BotQuickAccess = z.infer<typeof BotQuickAccessSchema>;

export const BotThreadEditSchema = scope.extend({
  threadId: id,
  title: z.string().trim().min(1).max(96).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type BotThreadEdit = z.infer<typeof BotThreadEditSchema>;

const memoryKey = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u);
const version = z.number().int().positive();
const timestamp = z.string().datetime({ offset: true });
const preference = scope.extend({
  text: z.string().trim().min(1).max(512),
  projectId: id.nullable(),
  key: memoryKey.nullable(),
});

export const BotMemorySchema = preference.extend({
  id,
  version,
  sourceTurnId: id.nullable(),
  sourceRunId: id.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
});
export type BotMemory = z.infer<typeof BotMemorySchema>;

export const BotMemorySuggestionSchema = preference.extend({
  turnId: id,
  threadId: id,
  updatedAt: timestamp,
});
export type BotMemorySuggestion = z.infer<typeof BotMemorySuggestionSchema>;
export const BotMemoriesSchema = z.object({
  memories: z.array(BotMemorySchema),
  suggestions: z.array(BotMemorySuggestionSchema),
});
export type BotMemories = z.infer<typeof BotMemoriesSchema>;

const replacement = z.object({ id, version, confirm: z.literal(true) });
export const BotMemorySaveSchema = preference.extend({
  key: memoryKey.optional(),
  id: id.optional(),
  version: version.optional(),
  replace: replacement.optional(),
});
export type BotMemorySave = z.infer<typeof BotMemorySaveSchema>;
export const BotMemoryDecisionSchema = scope.extend({
  turnId: id,
  accept: z.boolean(),
  replace: replacement.optional(),
});
export type BotMemoryDecision = z.infer<typeof BotMemoryDecisionSchema>;
export const BotMemoryFilterSchema = scope.extend({
  query: z.string().trim().max(160).optional(),
  projectId: id.nullable().optional(),
  source: z.enum(["manual", "chat", "run"]).optional(),
});
export type BotMemoryFilter = z.infer<typeof BotMemoryFilterSchema>;
export const BotMemorySourceSchema = z.object({
  turnId: id,
  threadId: id,
  title: z.string(),
  question: z.string(),
  createdAt: timestamp,
});
export type BotMemorySource = z.infer<typeof BotMemorySourceSchema>;
export const BotMemoryPreviewSchema = scope.extend({
  query: z.string().max(8000),
  projectIds: z.array(id).max(32),
});
export type BotMemoryPreview = z.infer<typeof BotMemoryPreviewSchema>;

const reviewRun = z.object({ runId: id, updatedAt: timestamp });
const reason = z.enum([
  "pending",
  "denied",
  "expired",
  "check_failed",
  "interrupted",
  "cancelled",
  "missing_key",
  "unauthorized",
  "failed",
]);
export type BotReviewReason = z.infer<typeof reason>;
export const BotReviewSchema = z.object({
  total: z.number().int().nonnegative(),
  successful: z.number().int().nonnegative(),
  issues: z.array(z.object({ projectId: id, reason, runs: z.array(reviewRun) })),
  repeats: z.array(
    z.object({
      projectId: id,
      runs: z.array(reviewRun),
      successful: z.number().int().nonnegative(),
      checksPassed: z.number().int().nonnegative(),
      checksFailed: z.number().int().nonnegative(),
      skills: z.array(id).max(3),
      automation: z.enum(["ready", "existing", "attention", "unavailable", "restricted"]),
    }),
  ),
});
export type BotReview = z.infer<typeof BotReviewSchema>;
export const BotRepeatDraftSchema = z.object({
  projectId: id,
  threadId: id,
  prompt: z.string().min(1).max(7000),
});
export type BotRepeatDraft = z.infer<typeof BotRepeatDraftSchema>;

export const BotLessonRunSchema = z.object({
  runId: id,
  projectId: id,
  status: z.enum(["succeeded", "merged"]),
  check: z.enum(["passed", "unconfigured", "unknown"]),
  updatedAt: timestamp,
});
export type BotLessonRun = z.infer<typeof BotLessonRunSchema>;
export const BotLessonDraftSchema = BotLessonRunSchema.extend({
  text: z.string().max(512),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type BotLessonDraft = z.infer<typeof BotLessonDraftSchema>;
export const BotLessonSaveSchema = scope.extend({
  runId: id,
  digest: BotLessonDraftSchema.shape.digest,
  confirm: z.literal(true),
  text: preference.shape.text,
  key: memoryKey.optional(),
});
export type BotLessonSave = z.infer<typeof BotLessonSaveSchema>;

// Only infer a key from an explicit label. Keep free-form preferences unkeyed.
export function botMemoryKey(text: string, explicit?: string) {
  const raw =
    explicit?.trim() ||
    text.trim().match(/^([\p{L}\p{N}][\p{L}\p{N} _.-]{0,63})[:：=](?![/=])\s*\S/u)?.[1];
  if (!raw) return null;
  const value = raw.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase();
  return memoryKey.safeParse(value).success ? value : null;
}

export const BotTemplateSchema = z.object({
  id: z.enum(["assistant", "reviewer", "writer", "researcher"]),
  name: z.string(),
  avatar: z.string(),
  instructions: z.string(),
});
export type BotTemplate = z.infer<typeof BotTemplateSchema>;
