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
export const botWorkbenchContract = {
  snapshot: oc.input(z.object({})).output(BotDeskSchema),
  result: oc.input(BotDeskResultSchema).output(BotDeskDetailSchema),
  read: oc.input(BotDeskReadSchema).output(z.object({ base64: z.string() })),
  choices: oc.input(z.object({})).output(z.array(BotDeskChoiceSchema)),
  chat: oc
    .input(
      BotQuestionSchema.pick({
        workspaceId: true,
        botId: true,
        question: true,
        requestId: true,
        threadId: true,
      }),
    )
    .output(z.object({ answer: z.string(), threadId: z.string() })),
};
