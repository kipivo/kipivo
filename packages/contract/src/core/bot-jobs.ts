import { oc } from "@orpc/contract";
import {
  BotJobInputSchema,
  BotJobSuggestionSchema,
  BotJobActionSchema,
  BotJobSchema,
  BotScopeSchema,
  EntityIdSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";
export const botJobsContract = {
  suggest: oc.input(BotJobSuggestionSchema).output(BotJobInputSchema),
  create: oc.input(BotJobInputSchema).output(BotJobSchema),
  list: oc.input(BotScopeSchema).output(z.array(BotJobSchema)),
  get: oc.input(BotScopeSchema.extend({ id: EntityIdSchema })).output(BotJobSchema),
  act: oc.input(BotJobActionSchema).output(BotJobSchema),
};
