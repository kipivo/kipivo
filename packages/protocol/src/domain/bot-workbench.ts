import { z } from "zod";

const id = z.string().min(1);
export const BotDeskScopeSchema = z.object({ workspaceId: id, botId: id });
export const BotDeskResultSchema = BotDeskScopeSchema.extend({ runId: id });
export type BotDeskResult = z.infer<typeof BotDeskResultSchema>;
export const BotDeskReadSchema = BotDeskResultSchema.extend({
  kind: z.enum(["file", "artifact"]),
  id,
  digest: id,
});
export type BotDeskRead = z.infer<typeof BotDeskReadSchema>;
export const BotDeskFileSchema = z.object({
  kind: z.enum(["file", "artifact"]),
  id,
  digest: id,
  name: id,
  type: id,
  size: z.number().nullable(),
});
export type BotDeskFile = z.infer<typeof BotDeskFileSchema>;
export const BotDeskDetailSchema = z.object({
  recovery: z.object({
    threadId: id.optional(),
    guarded: z.boolean(),
    model: id.optional(),
    checkpoint: z.string().optional(),
    approvals: z.number().int().nonnegative(),
    denied: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
  }),
  files: z.array(BotDeskFileSchema),
  diff: z.string().nullable(),
  digest: z.string().nullable(),
  summary: z.string(),
  truncated: z.boolean(),
});
export type BotDeskDetail = z.infer<typeof BotDeskDetailSchema>;
export const BotDeskChoiceSchema = BotDeskScopeSchema.extend({ name: id, modelProfile: id });
export const BotDeskEventSchema = BotDeskScopeSchema.extend({
  id,
  title: z.string(),
  projectId: id.optional(),
  runId: id.optional(),
  taskId: id.optional(),
  reviewAt: id.optional(),
  threadId: id.optional(),
  at: id,
  kind: z.enum(["jobs", "plans", "automations", "approval", "report", "run"]),
  state: z.string().optional(),
  check: z.string().optional(),
  active: z.boolean().optional(),
});
export type BotDeskEvent = z.infer<typeof BotDeskEventSchema>;
export const BotDeskSchema = z.object({
  bots: z.array(
    BotDeskChoiceSchema.extend({
      folders: z.array(
        z.object({
          id,
          name: id,
          valid: z.boolean(),
          revision: z.string().optional(),
          source: z.enum(["git", "directory"]).optional(),
        }),
      ),
    }),
  ),
  events: z.array(BotDeskEventSchema),
  background: z.boolean(),
});
export type BotDesk = z.infer<typeof BotDeskSchema>;
