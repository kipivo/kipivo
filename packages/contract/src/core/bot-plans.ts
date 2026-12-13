import { oc } from "@orpc/contract";
import {
  BotPlanConfigSchema,
  BotPlanSchema,
  BotPlanReceiptSchema,
  BotPlanScheduleSchema,
  BotScopeSchema,
  EntityIdSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";

const target = BotScopeSchema.extend({ id: EntityIdSchema });
const edit = target.extend({ version: BotPlanSchema.shape.version });
export const botPlansContract = {
  session: oc
    .input(
      z.object({
        source: z.enum(["desktop", "cli"]),
        expiresAt: z.string().datetime({ offset: true }).nullable(),
      }),
    )
    .output(z.boolean()),
  preview: oc
    .input(z.object({ schedule: BotPlanScheduleSchema }))
    .output(z.object({ nextAt: z.string() })),
  list: oc.input(BotScopeSchema).output(z.array(BotPlanSchema)),
  create: oc.input(BotPlanConfigSchema).output(BotPlanSchema),
  update: oc
    .input(BotPlanConfigSchema.extend({ ...edit.shape, confirmTarget: z.boolean().optional() }))
    .output(BotPlanSchema),
  pause: oc.input(edit).output(BotPlanSchema),
  resume: oc.input(edit).output(BotPlanSchema),
  remove: oc.input(edit).output(z.boolean()),
  run: oc.input(target.extend({ requestId: z.string().uuid() })).output(BotPlanReceiptSchema),
  history: oc
    .input(target.extend({ before: EntityIdSchema.optional() }))
    .output(z.array(BotPlanReceiptSchema)),
  reports: oc
    .input(
      BotScopeSchema.extend({
        threadId: EntityIdSchema.optional(),
        unreadOnly: z.boolean().optional(),
        before: EntityIdSchema.optional(),
      }),
    )
    .output(z.array(BotPlanReceiptSchema)),
  inbox: oc.input(z.object({ claim: z.boolean(), active: z.boolean().optional() })).output(
    z.array(
      BotPlanReceiptSchema.pick({
        id: true,
        botId: true,
        workspaceId: true,
        threadId: true,
        projectId: true,
      }).extend({
        botName: z.string(),
        count: z.number().int().nonnegative(),
        claimed: z.boolean(),
      }),
    ),
  ),
  notifications: oc.input(BotScopeSchema).output(z.array(BotPlanReceiptSchema)),
  read: oc.input(BotScopeSchema.extend({ receiptId: EntityIdSchema })).output(BotPlanReceiptSchema),
};
