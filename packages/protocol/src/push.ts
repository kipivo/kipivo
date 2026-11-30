import { z } from "zod";
import { id } from "./run";

export const pushLocale = z.enum(["en", "zh"]);
export type PushLocale = z.infer<typeof pushLocale>;
export const pushPlatform = z.enum(["ios", "android"]);
export type PushPlatform = z.infer<typeof pushPlatform>;
export const expoPushToken = z
  .string()
  .max(300)
  .regex(/^(?:Expo|Exponent)PushToken\[[\w-]+\]$/);
export const runProgressChannel = "run-progress";
export const runProgressData = z.strictObject({
  type: z.literal("run_progress"),
  runId: id,
  taskId: id,
  workspaceId: id,
});
export const runPushChannel = "run-updates";
export const runPushData = z.object({ task_id: id, run_id: id });
export const approvalPushData = z.strictObject({
  type: z.literal("approval.requested"),
  workspaceId: id,
  botId: id.nullable(),
  approvalId: id,
});

export const budgetPushData = z.strictObject({
  type: z.literal("budget_limit"),
  workspaceId: id,
  botId: id,
});

export const routineReportPushData = z.strictObject({
  type: z.literal("routine_report"),
  workspaceId: id,
  botId: id,
  routineId: id,
  runId: id.optional(),
  messageId: id,
});
