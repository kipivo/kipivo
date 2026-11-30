import { z } from "zod";
import { approvalPlan, approvalPreview, approvalQuestions, terminalMeta } from "./bot";
import { id } from "./run";

export const terminalApprovalRequest = z
  .strictObject({
    requestId: id,
    expiresAtMs: z.number().int().positive(),
    concurrent: z.boolean(),
    meta: terminalMeta.omit({ projectName: true }),
    kind: z.enum(["shell_command", "external_action", "agent_question", "plan_review"]),
    tool: z.string().regex(/^[a-zA-Z0-9_.:-]{1,80}$/),
    patchPreview: approvalPreview.optional(),
    patchTruncated: z.boolean().optional(),
    questions: approvalQuestions.optional(),
    planMarkdown: approvalPlan.optional(),
  })
  .refine(
    (request) =>
      (request.kind === "agent_question") === !!request.questions &&
      (request.kind === "plan_review") === !!request.planMarkdown &&
      (!request.patchTruncated || request.patchPreview !== undefined) &&
      (request.concurrent || (!request.questions && !request.planMarkdown)),
  );
export const terminalClose = z.strictObject({ reason: z.enum(["fallback", "resolved_locally"]) });
export const quickApprovalAction = z.enum(["approve", "reject"]);
export const approvalActionCategory = "kipivo-approval";
export const approvalPushChannel = "approval-requests";
