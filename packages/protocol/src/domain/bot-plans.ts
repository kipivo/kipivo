import { z } from "zod";

const id = z.string().min(1);
const wallTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  });
export const BotPlanScheduleSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("daily"),
    time: wallTime,
    timeZone,
    weekdaysOnly: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("interval"),
    intervalSeconds: z
      .number()
      .int()
      .min(60)
      .max(31 * 86400),
    timeZone,
  }),
]);
export type BotPlanSchedule = z.infer<typeof BotPlanScheduleSchema>;
export const BotPlanConfigSchema = z.object({
  workspaceId: id,
  botId: id,
  projectId: id,
  threadId: id,
  name: z.string().trim().min(1).max(96),
  goalId: id.nullable(),
  schedule: BotPlanScheduleSchema,
  notify: z.boolean(),
  quietHours: z
    .object({ start: wallTime, end: wallTime })
    .refine((v) => v.start !== v.end)
    .nullable(),
});
export type BotPlanConfig = z.infer<typeof BotPlanConfigSchema>;
const pauseReason = z.enum([
  "manual",
  "restored",
  "folder_missing",
  "thread_missing",
  "goal_inactive",
]);
export const BotPlanSchema = BotPlanConfigSchema.extend({
  id,
  version: z.number().int().positive(),
  nextAt: id,
  paused: pauseReason.nullable(),
});
export type BotPlan = z.infer<typeof BotPlanSchema>;
export const BotPlanFindingSchema = z.object({
  kind: z.enum(["run_failed", "check_failed", "approval"]),
  runId: id,
  approvalId: id.optional(),
  checkId: id.optional(),
  resolved: z.boolean(),
});
export type BotPlanFinding = z.infer<typeof BotPlanFindingSchema>;
export const BotPlanReceiptSchema = z.object({
  id,
  planId: id,
  workspaceId: id,
  botId: id,
  projectId: id,
  threadId: id,
  name: id,
  trigger: z.enum(["scheduled", "manual"]),
  scheduledFor: id,
  startedAt: id,
  completedAt: id.nullable(),
  status: z.enum(["pending", "reported", "quiet", "skipped", "failed"]),
  reason: z
    .enum([...pauseReason.options, "overlap", "no_change", "schedule_changed", "check_error"])
    .nullable(),
  findings: z.array(BotPlanFindingSchema),
  notify: z.boolean(),
  readAt: id.nullable(),
});
export type BotPlanReceipt = z.infer<typeof BotPlanReceiptSchema>;
