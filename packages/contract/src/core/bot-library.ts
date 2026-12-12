import { oc } from "@orpc/contract";
import {
  BotQuickAccessSchema,
  BotSchema,
  BotScopeSchema,
  BotThreadSchema,
  BotThreadEditSchema,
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
  memories: oc.input(BotMemoryFilterSchema).output(BotMemoriesSchema),
  memorySource: oc.input(entry).output(BotMemorySourceSchema.nullable()),
  memoryPreview: oc.input(BotMemoryPreviewSchema).output(z.array(BotMemorySchema)),
  saveMemory: oc.input(BotMemorySaveSchema).output(BotMemorySchema),
  removeMemory: oc.input(entry).output(z.boolean()),
  decideMemory: oc.input(BotMemoryDecisionSchema).output(z.boolean()),
};
