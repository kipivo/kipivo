import { botTemplate } from "./productivity";
import { z } from "zod";
import { fileIds } from "./files";
import { bot, botActivity, botFields, botMessage, cloudTurnStatus } from "./bot";
import {
  runnerLabels,
  executorName,
  id,
  modelName,
  prompt,
  profileLabel,
  runFlowMode,
} from "./run";
import { empty, workspaceId, botId, time, read, write } from "./rpc-base";

export const botContracts = {
  bots: {
    runtimeOptions: read.input(workspaceId).output(z.strictObject({ cloudEnabled: z.boolean() })),
    list: read.input(workspaceId).output(z.array(bot)),
    get: read.input(botId).output(bot),
    create: write.input(botFields.extend({ workspaceId: id })).output(bot),
    update: write.input(botFields.partial().extend({ botId: id })).output(bot),
    delete: write.input(botId).output(empty),
    activity: read.input(workspaceId).output(botActivity),
    template: read.input(botId).output(botTemplate),
    importTemplate: write.input(workspaceId.extend({ template: botTemplate })).output(bot),
    organize: write
      .input(
        botId.extend({ pinned: z.boolean().optional(), snoozedUntil: time.nullable().optional() }),
      )
      .output(bot),
  },
  messages: {
    turn: read.input(botId.extend({ messageId: id })).output(
      z.strictObject({
        status: cloudTurnStatus,
        reply: botMessage.nullable(),
        approvalId: id.nullable(),
        runId: id.nullable(),
      }),
    ),
    list: read
      .input(botId.extend({ before: id.optional(), anchor: id.optional() }))
      .output(z.array(botMessage)),
    stop: write.input(botId.extend({ messageId: id })).output(empty),
    send: write
      .input(
        botId.extend({
          content: prompt,
          dispatch: z.boolean().optional(),
          projectId: id.optional(),
          requiredLabels: runnerLabels.optional(),
          flowMode: runFlowMode.optional(),
          profile: profileLabel.optional(),
          executor: executorName.optional(),
          model: modelName.optional(),
          fileIds: fileIds.optional(),
        }),
      )
      .output(z.strictObject({ message: botMessage, runId: id.nullable() })),
  },
};
