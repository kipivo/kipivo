import { z } from "zod";
import { quickApprovalAction } from "./terminal";
import { approval, approvalEffect, approvalAnswers, approvalRule, approvalTarget } from "./bot";
import { deliveryMode, id, prompt, reviewCommentInput, runInputText } from "./run";
import { empty, workspaceId, runId, botId, approvalId, read, write } from "./rpc-base";

export const approvalContracts = {
  approvals: {
    list: read.input(botId).output(z.array(approval)),
    listWorkspace: read
      .input(workspaceId.extend({ pending: z.boolean().optional(), before: id.optional() }))
      .output(z.array(approval)),
    listRun: read.input(runId).output(z.array(approval)),
    get: read.input(approvalId).output(approval),
    quickDecide: write.input(approvalId.extend({ decision: quickApprovalAction })).output(approval),
    decide: write
      .input(
        approvalId.extend({
          decision: z.enum(["approve", "reject"]),
          addAllow: z.boolean().optional(),
          addBlock: z.boolean().optional(),
          note: runInputText.optional(),
          answers: approvalAnswers.optional(),
          confirmTruncated: z.boolean().optional(),
          confirmIssueTransition: z.boolean().optional(),
          deliveryMode: deliveryMode.optional(),
          feedback: prompt.optional(),
          inlineComments: z.array(reviewCommentInput).max(50).optional(),
        }),
      )
      .output(approval),
  },
  approvalRules: {
    list: read.input(workspaceId).output(z.array(approvalRule)),
    upsert: write
      .input(workspaceId.extend({ target: approvalTarget, effect: approvalEffect }))
      .output(approvalRule),
    remove: write.input(z.strictObject({ ruleId: id })).output(empty),
  },
};
