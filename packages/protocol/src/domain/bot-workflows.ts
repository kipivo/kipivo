import { z } from "zod";
import { AssistantEventSchema } from "./assistant.js";
import { BotJobInputSchema } from "./bot-jobs.js";

const id = z.string().trim().min(1).max(160);
export const WorkflowInputSchema = BotJobInputSchema.omit({
  threadId: true,
  reviewAt: true,
}).extend({
  id: z.string().uuid(),
  version: z.number().int().nonnegative(),
  enabled: z.boolean(),
  trigger: z.union([z.literal("manual"), AssistantEventSchema.shape.kind]),
  projectId: id.optional(),
  source: id.optional(),
  decision: AssistantEventSchema.shape.decision.optional(),
});
export type WorkflowInput = z.infer<typeof WorkflowInputSchema>;
export const WorkflowSchema = WorkflowInputSchema.extend({
  updatedAt: z.string().datetime(),
  lastJobId: id.optional(),
  lastEventId: id.optional(),
  blocked: z.boolean(),
});
export type Workflow = z.infer<typeof WorkflowSchema>;
