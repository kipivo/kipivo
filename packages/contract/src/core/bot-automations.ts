import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  BotAutomationSchema,
  BotAutomationReceiptSchema,
  BotAutomationActionSchema,
  BotAutomationInputSchema,
  BotScopeSchema,
  EntityIdSchema,
} from "@kipivo/protocol/domain";

const target = BotScopeSchema.extend({ id: EntityIdSchema });
export const botAutomationsContract = {
  create: oc
    .input(BotAutomationInputSchema.extend({ fromRunId: EntityIdSchema.optional() }))
    .output(BotAutomationSchema),
  list: oc.input(BotScopeSchema).output(z.array(BotAutomationSchema)),
  get: oc.input(target).output(BotAutomationSchema),
  act: oc.input(BotAutomationActionSchema).output(BotAutomationSchema),
  history: oc
    .input(target.extend({ before: EntityIdSchema.optional() }))
    .output(z.array(BotAutomationReceiptSchema)),
};
