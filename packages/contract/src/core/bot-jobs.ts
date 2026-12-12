import { oc } from "@orpc/contract";
import {
  BotJobInputSchema,
  BotJobPlanSchema,
  BotJobRevisionSchema,
  BotJobSuggestionSchema,
  BotJobActionSchema,
  BotJobSchema,
  BotScopeSchema,
  EntityIdSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";
export const botJobsContract = {
  updates: oc.input(BotScopeSchema.extend({ threadId: EntityIdSchema })).output(
    z.array(
      BotJobSchema.pick({
        id: true,
        title: true,
        status: true,
        updatedAt: true,
        reviewAt: true,
      }).extend({
        completed: z.number().int(),
        total: z.number().int(),
        approvals: z.number().int(),
      }),
    ),
  ),
  plan: oc.input(BotJobPlanSchema).output(BotJobSchema),
  revise: oc.input(BotJobRevisionSchema).output(BotJobSchema),
  suggest: oc.input(BotJobSuggestionSchema).output(BotJobInputSchema),
  create: oc.input(BotJobInputSchema).output(BotJobSchema),
  list: oc.input(BotScopeSchema).output(z.array(BotJobSchema)),
  get: oc.input(BotScopeSchema.extend({ id: EntityIdSchema })).output(BotJobSchema),
  act: oc.input(BotJobActionSchema).output(BotJobSchema),
};
