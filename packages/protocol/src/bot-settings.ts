import { z } from "zod";
import { id, label, prompt } from "./run";

const time = z.iso.datetime();
const cleanText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !text.includes("\0"));

export const routineMode = z.enum(["in_chat", "alongside"]);
export const routineFields = z.strictObject({
  name: label,
  cron: cleanText(120),
  timezone: cleanText(100),
  prompt,
  mode: routineMode,
  endsAt: time.nullable().optional(),
  onlyNotifyOnChange: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export const routine = routineFields.extend({
  id,
  workspaceId: id,
  botId: id,
  endsAt: time.nullable(),
  enabled: z.boolean(),
  nextRunAt: time.nullable(),
  lastRunAt: time.nullable(),
});

export const memoryScope = z.enum(["bot", "workspace"]);
export const memoryFields = z.strictObject({
  workspaceId: id,
  botId: id.nullable().optional(),
  scope: memoryScope,
  content: cleanText(16_000),
  sourceMessageId: id.nullable().optional(),
});
export const memory = memoryFields.extend({
  id,
  botId: id.nullable(),
  sourceMessageId: id.nullable(),
  createdAt: time,
});
export const suggestionTarget = z.enum(["memory", "skill"]);
export const suggestionStatus = z.enum(["pending", "accepted", "dismissed"]);
export const suggestionContent = cleanText(16_000);
export const memorySuggestion = z.strictObject({
  id,
  workspaceId: id,
  projectId: id.nullable(),
  botId: id.nullable(),
  sourceRunId: id,
  suggestedContent: suggestionContent,
  targetKind: suggestionTarget,
  status: suggestionStatus,
  createdAt: time,
});
export const skillAvailability = z.enum(["all_workspaces", "selected"]);
export const maxSkillInstructions = 64 * 1024;
export const skillFields = z.strictObject({
  workspaceId: id,
  name: cleanText(200),
  instructions: cleanText(maxSkillInstructions),
  description: cleanText(1024).nullable().optional(),
  createdByBotId: id.nullable().optional(),
  availability: skillAvailability.optional(),
  workspaceIds: z.array(id).max(16).optional(),
});
export const skill = skillFields.extend({ id, createdByBotId: id.nullable() });

export const channelProvider = z.enum(["telegram", "slack", "discord", "feishu"]);
export const channelBinding = z.strictObject({
  id,
  workspaceId: id,
  botId: id,
  provider: channelProvider,
  chatId: z.string().min(1).max(64),
  label: z.string().max(200).nullable(),
  createdAt: time,
});
export const channelLink = z.strictObject({ code: z.string().min(1).max(128), expiresAt: time });
