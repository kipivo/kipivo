import { z } from "zod";
import { fileIds } from "./files";
import { takeoverReason } from "./sandbox";
import { executorName, id, label, modelName, prompt, runStatus, sha } from "./run";

export const botRuntimeMode = z.enum(["runner_executor", "cloud_pi"]);
export const approvalMode = z.enum(["ask", "auto", "never"]);
export const botFields = z.strictObject({
  name: label,
  rolePrompt: prompt,
  defaultProjectId: id.nullable().optional(),
  defaultExecutor: executorName,
  defaultModel: modelName.nullable().optional(),
  approvalMode: approvalMode.optional(),
  sandboxComputerId: id.nullable().optional(),
  runtimeMode: botRuntimeMode.optional(),
  preferredRunnerId: id.nullable().optional(),
});

export const bot = botFields.extend({
  id,
  workspaceId: id,
  defaultProjectId: id.nullable(),
  defaultModel: modelName.nullable(),
  approvalMode,
  sandboxComputerId: id.nullable(),
  runtimeMode: botRuntimeMode,
  preferredRunnerId: id.nullable(),
  createdAt: z.iso.datetime(),
});

export const botMessageRole = z.enum(["user", "assistant", "system"]);
export const botMessageKind = z.enum([
  "text",
  "run_card",
  "approval_card",
  "routine_report",
  "checkpoint_restore",
  "subagent_result",
]);
export const cloudTurnStatus = z.enum(["queued", "running", "complete", "failed", "cancelled"]);
export const botLimitCode = z.enum(["spending_limit_reached", "loop_limit_reached"]);
export type BotLimitCode = z.infer<typeof botLimitCode>;
export const botMessage = z.strictObject({
  id,
  botId: id,
  role: botMessageRole,
  kind: botMessageKind,
  content: z.string().max(32_000),
  runId: id.nullable(),
  projectId: id.nullable(),
  approvalId: id.nullable(),
  fileIds: fileIds.optional(),
  cloudTurnStatus: cloudTurnStatus.nullable().optional(),
  executor: executorName.nullable().optional(),
  model: modelName.nullable().optional(),
  failureCode: botLimitCode.nullable().optional(),
  createdAt: z.iso.datetime(),
});

export const subagentResult = z.strictObject({
  label: label.nullable(),
  title: label,
  status: runStatus,
  summary: z.string().max(16_000).nullable(),
  executor: executorName,
  model: modelName.nullable(),
});

export const approvalKind = z.enum([
  "merge_diff",
  "shell_command",
  "external_action",
  "human_takeover",
]);
export const approvalStatus = z.enum(["pending", "approved", "rejected", "expired"]);
export const approvalEffect = z.enum(["allow", "block"]);
export const approvalTarget = z.strictObject({
  kind: z.enum(["tool", "command", "domain"]),
  value: z
    .string()
    .trim()
    .min(1)
    .max(4_096)
    .refine((value) => !value.includes("\0")),
});
export const approvalPayload = z.strictObject({
  target: approvalTarget,
  headSha: sha.optional(),
  description: z.string().max(32_000).optional(),
  requiresTruncationConfirmation: z.boolean().optional(),
  takeoverReason: takeoverReason.optional(),
  computerId: id.optional(),
});
export const approval = z.strictObject({
  id,
  workspaceId: id,
  botId: id,
  runId: id.nullable(),
  kind: approvalKind,
  payload: approvalPayload,
  status: approvalStatus,
  expiresAt: z.iso.datetime().nullable(),
  decidedBy: id.nullable(),
  decidedAt: z.iso.datetime().nullable(),
});
export const approvalRule = z.strictObject({
  id,
  workspaceId: id,
  target: approvalTarget,
  effect: approvalEffect,
});

export const botActivity = z.strictObject({
  runs: z.array(
    z.strictObject({ id, taskId: id, projectId: id, botId: id, status: runStatus, title: label }),
  ),
  approvals: z.array(approval),
});
