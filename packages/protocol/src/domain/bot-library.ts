import { z } from "zod";

const id = z.string().min(1);
const scope = z.object({ workspaceId: id, botId: id });
export const BotThreadEditSchema = scope.extend({
  threadId: id,
  title: z.string().trim().min(1).max(96).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export type BotThreadEdit = z.infer<typeof BotThreadEditSchema>;

export const BotMemorySchema = scope.extend({
  id,
  text: z.string().trim().min(1).max(512),
  projectId: id.nullable(),
  updatedAt: z.string().datetime({ offset: true }),
});
export type BotMemory = z.infer<typeof BotMemorySchema>;
export const BotMemorySuggestionSchema = BotMemorySchema.omit({ id: true }).extend({
  turnId: id,
  threadId: id,
});
export type BotMemorySuggestion = z.infer<typeof BotMemorySuggestionSchema>;
export const BotMemoriesSchema = z.object({
  memories: z.array(BotMemorySchema),
  suggestions: z.array(BotMemorySuggestionSchema),
});
export type BotMemories = z.infer<typeof BotMemoriesSchema>;

export const BotTemplateSchema = z.object({
  id: z.enum(["assistant", "reviewer", "writer", "researcher"]),
  name: z.string(),
  avatar: z.string(),
  instructions: z.string(),
});
export type BotTemplate = z.infer<typeof BotTemplateSchema>;
