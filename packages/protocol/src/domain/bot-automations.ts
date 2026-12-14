import { z } from "zod";
import { BotPlanScheduleSchema } from "./bot-plans.js";

const id = z.string().min(1).max(160);
const scope = z.object({ workspaceId: id, botId: id, projectId: id.optional(), threadId: id });
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.string().datetime({ offset: true });
const file = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(
    (path) =>
      !/[\p{Cc}\\:]/u.test(path) &&
      path.split("/").every((part) => part.length > 0 && !part.startsWith(".")),
  );
const repository = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
  .refine((value) => !value.endsWith("/.") && !value.endsWith("/.."));
const githubEvent = z.enum(["github_issue", "github_pr", "github_ci_failed"]);
export const BotEventScheduleSchema = z.discriminatedUnion("event", [
  z.object({ kind: z.literal("event"), event: githubEvent, repository }).strict(),
  z.object({ kind: z.literal("event"), event: z.literal("git_commit") }).strict(),
  z.object({ kind: z.literal("event"), event: z.literal("file_changed"), path: file }).strict(),
  z.object({ kind: z.literal("event"), event: z.literal("check_failed") }).strict(),
]);
export type BotEventSchedule = z.infer<typeof BotEventScheduleSchema>;
const trigger = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("git_commit"),
    head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  }),
  z.object({
    event: z.literal("file_changed"),
    path: file,
    change: z.enum(["created", "modified", "deleted"]),
  }),
  z.object({ event: githubEvent, repository, number: z.number().int().positive() }),
  z.object({ event: z.literal("check_failed"), sourceRunId: id, checkId: id }),
]);
export const BotAutomationInputSchema = scope.extend({
  mode: z.enum(["task", "chat"]).optional(),
  delivery: z.literal("message").optional(),
  name: z.string().trim().min(1).max(96),
  prompt: z.string().trim().min(1).max(7000),
  schedule: z.union([BotPlanScheduleSchema, BotEventScheduleSchema]),
  maxRuns: z.number().int().min(1).max(100),
  failureLimit: z.number().int().min(1).max(5),
});
export type BotAutomationInput = z.infer<typeof BotAutomationInputSchema>;

export const BotAutomationReasonSchema = z.enum([
  "manual",
  "event_unavailable",
  "restored",
  "scope_changed",
  "target_changed",
  "auth_expired",
  "busy",
  "missed",
  "limit",
  "failure_limit",
  "dispatch_failed",
  "interrupted",
  "rejected",
  "run_failed",
  "cancelled",
  "unknown",
]);
export type BotAutomationReason = z.infer<typeof BotAutomationReasonSchema>;

export const BotAutomationSchema = BotAutomationInputSchema.extend({
  id,
  version: z.number().int().positive(),
  digest,
  createdAt: timestamp,
  updatedAt: timestamp,
  nextAt: timestamp,
  eventCursor: z.string().max(128).optional(),
  status: z.enum(["draft", "enabled", "paused", "exhausted", "removed"]),
  reason: BotAutomationReasonSchema.nullable(),
  attempts: z.number().int().nonnegative(),
  consecutiveFailures: z.number().int().nonnegative(),
  folder: z.string().optional(),
  modelProfile: id,
  modelSource: z.literal("conversation").optional(),
  provider: z.string(),
  modelId: z.string(),
  endpoint: z.string().optional(),
  environment: z.enum(["local", "container"]).optional(),
  fingerprint: digest,
});
export type BotAutomation = z.infer<typeof BotAutomationSchema>;

export const BotAutomationReceiptSchema = scope.extend({
  id,
  automationId: id,
  scheduledFor: timestamp,
  startedAt: timestamp,
  completedAt: timestamp.nullable(),
  status: z.enum([
    "dispatching",
    "running",
    "awaiting_approval",
    "succeeded",
    "failed",
    "skipped",
    "uncertain",
    "cancelled",
  ]),
  reason: BotAutomationReasonSchema.nullable(),
  runId: id.optional(),
  turnId: id.optional(),
  trigger: trigger.optional(),
});
export type BotAutomationReceipt = z.infer<typeof BotAutomationReceiptSchema>;

// Execution progress is a read projection, never part of the approved draft.
export const BotAutomationListItemSchema = BotAutomationSchema.extend({
  latestRun: BotAutomationReceiptSchema.pick({ status: true, reason: true }).optional(),
});
export type BotAutomationListItem = z.infer<typeof BotAutomationListItemSchema>;

export const BotAutomationActionSchema = z.object({
  workspaceId: id,
  botId: id,
  id,
  version: z.number().int().positive(),
  action: z.enum(["enable", "pause", "refresh", "remove"]),
  confirmDigest: digest.optional(),
});
export type BotAutomationAction = z.infer<typeof BotAutomationActionSchema>;
