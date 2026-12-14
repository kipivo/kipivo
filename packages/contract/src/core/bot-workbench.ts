import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  BotDeskChoiceSchema,
  BotDeskSchema,
  BotDeskDetailSchema,
  BotDeskReadSchema,
  BotDeskResultSchema,
  BotQuestionSchema,
} from "@kipivo/protocol/domain";
// Omit the cursor for an immediate snapshot. A matching cursor waits for a change.
export const replyProgress = oc
  .input(
    BotQuestionSchema.pick({ workspaceId: true, botId: true, requestId: true }).extend({
      afterLength: z.number().int().nonnegative().optional(),
    }),
  )
  .output(z.string().nullable());

export const botWorkbenchContract = {
  progress: replyProgress,
  snapshot: oc.input(z.object({ watchProjects: z.boolean().optional() })).output(BotDeskSchema),
  result: oc.input(BotDeskResultSchema).output(BotDeskDetailSchema),
  read: oc.input(BotDeskReadSchema).output(z.object({ base64: z.string() })),
  choices: oc.input(z.object({})).output(
    z.array(
      BotDeskChoiceSchema.extend({
        progress: z.object({
          active: z.number(),
          approvals: z.number(),
          failed: z.number(),
          unread: z.number(),
        }),
        models: z.array(
          z.object({
            name: z.string(),
            modelId: z.string(),
            modelRevision: z.string(),
            origin: z.string(),
          }),
        ),
      }),
    ),
  ),
  stop: oc
    .input(BotQuestionSchema.pick({ workspaceId: true, botId: true, requestId: true }))
    .output(z.boolean()),
  chat: oc
    .input(
      BotQuestionSchema.pick({
        workspaceId: true,
        botId: true,
        question: true,
        uiLocale: true,
        modelProfile: true,
        modelRevision: true,
        fallback: true,
        requestId: true,
        threadId: true,
      }),
    )
    .output(
      z.object({ answer: z.string(), threadId: z.string(), answeredBy: z.string().optional() }),
    ),
};
