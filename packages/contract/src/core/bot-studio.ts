import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  BotScopeSchema as scope,
  EntityIdSchema as id,
  BotUsageSchema,
  BotUsagePolicySchema,
  BotSummarySchema,
  BotGuideSchema,
  BotGuideSaveSchema,
  BotFollowUpSchema,
} from "@kipivo/protocol/domain";
export const botStudioContract = {
  usage: oc.input(scope).output(BotUsageSchema),
  configure: oc
    .input(
      scope.extend({
        profileRevision: z.string().length(64),
        policy: BotUsagePolicySchema,
        confirm: z.literal(true),
      }),
    )
    .output(BotUsageSchema),
  summary: oc
    .input(
      scope.extend({
        threadId: id,
        projectIds: z.array(id).max(32),
        query: z.string().trim().max(160).optional(),
      }),
    )
    .output(BotSummarySchema),
  guideDraft: oc.input(scope.extend({ projectId: id, runId: id })).output(z.string()),
  guides: oc.input(scope).output(z.array(BotGuideSchema)),
  saveGuide: oc.input(BotGuideSaveSchema).output(BotGuideSchema),
  removeGuide: oc
    .input(scope.extend({ id, version: z.number().int().positive(), confirm: z.literal(true) }))
    .output(z.boolean()),
  followUps: oc.input(scope).output(z.array(BotFollowUpSchema)),
};
