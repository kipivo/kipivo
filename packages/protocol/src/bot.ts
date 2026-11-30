import { z } from "zod";
import { issueProvider } from "./issues";
import { fileIds } from "./files";
import { takeoverReason } from "./sandbox";
import {
  executorName,
  id,
  label,
  modelName,
  prompt,
  runnerLabels,
  runInputText,
  runStatus,
  sha,
} from "./run";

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
  requiredLabels: runnerLabels.optional(),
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
  pinnedAt: z.iso.datetime().nullable().optional(),
  snoozedUntil: z.iso.datetime().nullable().optional(),
});

export const botMessageRole = z.enum(["user", "assistant", "system"]);
export const botMessageKind = z.enum([
  "text",
  "run_card",
  "approval_card",
  "routine_report",
  "checkpoint_restore",
  "subagent_result",
  "external_question",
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
  "agent_question",
  "plan_review",
]);
export const approvalStatus = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
  "resolved_locally",
]);
export const approvalSource = z.enum(["run", "terminal_hook"]);
export const terminalMeta = z.strictObject({
  agent: z.enum(["claude", "codex"]),
  projectId: id.optional(),
  projectName: label.optional(),
  terminalApp: z.enum(["ghostty", "iterm", "terminal"]).optional(),
});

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
export const approvalContext = z.strictObject({
  lastUserPrompt: runInputText.optional(),
  agentExcerpt: runInputText.optional(),
});
const optionId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const approvalQuestions = z
  .array(
    z.strictObject({
      id: optionId,
      prompt: runInputText,
      options: z
        .array(
          z.strictObject({
            id: optionId,
            label,
            description: runInputText.optional(),
            preview: runInputText.optional(),
          }),
        )
        .max(16)
        .refine((items) => new Set(items.map(({ id }) => id)).size === items.length),
      multiSelect: z.boolean().optional(),
      allowCustom: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(8)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length);
export const approvalAnswers = z
  .record(optionId, z.union([z.array(optionId).min(1).max(16), runInputText]))
  .refine((answers) => Object.keys(answers).length > 0 && Object.keys(answers).length <= 8);
export const approvalPreview = z
  .string()
  .max(12_000)
  .refine((text) => !text.includes("\0"));
export const approvalPlan = z
  .string()
  .min(1)
  .max(16_000)
  .refine((text) => !text.includes("\0"));
export const approvalPayload = z.strictObject({
  target: approvalTarget,
  headSha: sha.optional(),
  description: z.string().max(32_000).optional(),
  issueTransition: z
    .object({ provider: issueProvider, target: z.string().max(120), revision: id })
    .optional(),
  requiresTruncationConfirmation: z.boolean().optional(),
  minApproverRole: z.enum(["maintainer", "owner"]).optional(),
  takeoverReason: takeoverReason.optional(),
  computerId: id.optional(),
  context: approvalContext.optional(),
  patchPreview: approvalPreview.optional(),
  patchTruncated: z.boolean().optional(),
  questions: approvalQuestions.optional(),
  planMarkdown: approvalPlan.optional(),
  acceptsNote: z.boolean().optional(),
});
export const approval = z.strictObject({
  id,
  workspaceId: id,
  botId: id.nullable(),
  runId: id.nullable(),
  kind: approvalKind,
  payload: approvalPayload,
  status: approvalStatus,
  expiresAt: z.iso.datetime().nullable(),
  decidedBy: id.nullable(),
  decidedAt: z.iso.datetime().nullable(),
  note: runInputText.nullable().optional(),
  answers: approvalAnswers.nullable().optional(),
  source: approvalSource.optional(),
  terminalMeta: terminalMeta.nullable().optional(),
  terminalRunnerId: id.nullable().optional(),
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
