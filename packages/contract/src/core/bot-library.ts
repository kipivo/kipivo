import { oc } from "@orpc/contract";
import {
  BotQuickAccessSchema,
  BotSchema,
  BotScopeSchema,
  BotThreadSchema,
  BotThreadEditSchema,
  BotReviewSchema,
  BotRepeatDraftSchema,
  BotLessonRunSchema,
  BotLessonDraftSchema,
  BotLessonSaveSchema,
  BotMemoriesSchema,
  BotMemorySchema,
  BotMemorySourceSchema,
  BotMemoryPreviewSchema,
  BotMemoryFilterSchema,
  BotMemorySaveSchema,
  BotMemoryDecisionSchema,
  BotTemplateSchema,
  EntityIdSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";

const confirmed = BotScopeSchema.extend({ confirm: z.literal(true) });
const entry = BotScopeSchema.extend({ id: EntityIdSchema });
export const botLibraryContract = {
  quickAccess: oc.input(z.object({})).output(BotQuickAccessSchema),
  templates: oc
    .input(z.object({ language: z.enum(["en", "zh"]).optional() }))
    .output(z.array(BotTemplateSchema)),
  copy: oc.input(BotScopeSchema.extend({ name: BotSchema.shape.name })).output(BotSchema),
  disable: oc.input(confirmed).output(BotSchema),
  enable: oc.input(BotScopeSchema).output(BotSchema),
  remove: oc.input(confirmed).output(z.boolean()),
  threads: oc
    .input(
      BotScopeSchema.extend({
        query: z.string().trim().max(160).optional(),
        archived: z.boolean().optional(),
      }),
    )
    .output(z.array(BotThreadSchema)),
  editThread: oc.input(BotThreadEditSchema).output(BotThreadSchema),
  review: oc
    .input(BotScopeSchema.extend({ projectId: EntityIdSchema.optional() }))
    .output(BotReviewSchema),
  repeatDraft: oc
    .input(BotScopeSchema.extend({ projectId: EntityIdSchema, runId: EntityIdSchema }))
    .output(BotRepeatDraftSchema),
  lessonRuns: oc
    .input(BotScopeSchema.extend({ projectId: EntityIdSchema.optional() }))
    .output(z.array(BotLessonRunSchema)),
  lessonDraft: oc
    .input(BotScopeSchema.extend({ runId: EntityIdSchema }))
    .output(BotLessonDraftSchema),
  saveLesson: oc.input(BotLessonSaveSchema).output(BotMemorySchema),
  memories: oc.input(BotMemoryFilterSchema).output(BotMemoriesSchema),
  memorySource: oc.input(entry).output(BotMemorySourceSchema.nullable()),
  memoryPreview: oc.input(BotMemoryPreviewSchema).output(z.array(BotMemorySchema)),
  saveMemory: oc.input(BotMemorySaveSchema).output(BotMemorySchema),
  removeMemory: oc.input(entry).output(z.boolean()),
  decideMemory: oc.input(BotMemoryDecisionSchema).output(z.boolean()),
};
