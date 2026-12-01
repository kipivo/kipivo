import { importTemplate, organizeBot, templateForBot } from "../productivity/bot-templates";
import { requireWorkspaceAccess } from "../access";
import { listApprovalRules, removeApprovalRule, upsertApprovalRule } from "../bots/approval-rules";
import {
  approvalDto,
  decideApproval,
  getApproval,
  listApprovals,
  listRunApprovals,
  listWorkspaceApprovals,
} from "../bots/bot-approvals";
import {
  botActivity,
  botDto,
  createBot,
  deleteBot,
  listBots,
  listMessages,
  ownedBot,
  sendBotMessage,
  stopBotMessage,
  updateBot,
  type BotServices,
} from "../bots/bots";
import { getMessageTurn } from "../bots/messages";
import { importSkill } from "../bots/import-skill";
import { listMemorySuggestions, resolveMemorySuggestion } from "../bots/memory-suggestions";
import type { IntegrationTransport } from "../integrations/network";
import type { ChannelGateway } from "../channels";
import {
  createMemory,
  createSkill,
  listMemories,
  listSkills,
  removeMemory,
  removeSkill,
  updateSkill,
} from "../bots/memory";
import {
  createRoutine,
  listRoutines,
  listWorkspaceRoutines,
  removeRoutine,
  updateRoutine,
} from "../routines/routines";
import type { ProtectedApi } from "./implementers";

export function botRoutes(
  protectedApi: ProtectedApi,
  botServices: BotServices,
  channels: ChannelGateway,
  skillTransport?: IntegrationTransport,
) {
  const { db, cloud } = botServices;
  return {
    bots: {
      template: protectedApi.bots.template.handler(({ context, input }) =>
        templateForBot(botServices, context.userId, input.botId),
      ),
      importTemplate: protectedApi.bots.importTemplate.handler(({ context, input }) =>
        importTemplate(botServices, context.userId, input),
      ),
      organize: protectedApi.bots.organize.handler(({ context, input }) =>
        organizeBot(botServices, context.userId, input),
      ),
      runtimeOptions: protectedApi.bots.runtimeOptions.handler(async ({ context, input }) => {
        await requireWorkspaceAccess(db, context.userId, input.workspaceId);
        return { cloudEnabled: !!cloud };
      }),
      list: protectedApi.bots.list.handler(({ context, input }) =>
        listBots(db, context.userId, input.workspaceId),
      ),
      get: protectedApi.bots.get.handler(async ({ context, input }) =>
        botDto(await ownedBot(db, context.userId, input.botId)),
      ),
      create: protectedApi.bots.create.handler(({ context, input }) =>
        createBot(botServices, context.userId, input),
      ),
      update: protectedApi.bots.update.handler(({ context, input }) =>
        updateBot(botServices, context.userId, input),
      ),
      delete: protectedApi.bots.delete.handler(async ({ context, input }) => {
        await deleteBot(botServices, context.userId, input.botId);
        return {};
      }),
      activity: protectedApi.bots.activity.handler(async ({ context, input }) => {
        const { runs, approvals } = await botActivity(db, context.userId, input.workspaceId);
        return { runs, approvals: approvals.map(approvalDto) };
      }),
    },
    messages: {
      stop: protectedApi.messages.stop.handler(async ({ context, input }) => {
        await stopBotMessage(botServices, context.userId, input);
        return {};
      }),
      turn: protectedApi.messages.turn.handler(({ context, input }) =>
        getMessageTurn(db, context.userId, input),
      ),
      list: protectedApi.messages.list.handler(({ context, input }) =>
        listMessages(db, context.userId, input),
      ),
      send: protectedApi.messages.send.handler(({ context, input }) =>
        sendBotMessage(botServices, context.userId, input),
      ),
    },
    routines: {
      list: protectedApi.routines.list.handler(({ context, input }) =>
        listRoutines(db, context.userId, input),
      ),
      listWorkspace: protectedApi.routines.listWorkspace.handler(({ context, input }) =>
        listWorkspaceRoutines(db, context.userId, input),
      ),
      create: protectedApi.routines.create.handler(({ context, input }) =>
        createRoutine(botServices, context.userId, input),
      ),
      update: protectedApi.routines.update.handler(({ context, input }) =>
        updateRoutine(botServices, context.userId, input),
      ),
      remove: protectedApi.routines.remove.handler(({ context, input }) =>
        removeRoutine(botServices, context.userId, input),
      ),
    },
    channels: {
      list: protectedApi.channels.list.handler(({ context, input }) =>
        channels.list(context.userId, input),
      ),
      providers: protectedApi.channels.providers.handler(({ context, input }) =>
        channels.providers(context.userId, input),
      ),
      createLink: protectedApi.channels.createLink.handler(({ context, input }) =>
        channels.bind(context.userId, input),
      ),
      unbind: protectedApi.channels.unbind.handler(async ({ context, input }) => {
        await channels.unbind(context.userId, input);
        return {};
      }),
    },
    memories: {
      listSuggestions: protectedApi.memories.listSuggestions.handler(({ context, input }) =>
        listMemorySuggestions(db, context.userId, input.workspaceId),
      ),
      resolveSuggestion: protectedApi.memories.resolveSuggestion.handler(({ context, input }) =>
        resolveMemorySuggestion(botServices, context.userId, input),
      ),
      list: protectedApi.memories.list.handler(({ context, input }) =>
        listMemories(db, context.userId, input),
      ),
      create: protectedApi.memories.create.handler(({ context, input }) =>
        createMemory(botServices, context.userId, input),
      ),
      remove: protectedApi.memories.remove.handler(async ({ context, input }) => {
        await removeMemory(botServices, context.userId, input.memoryId);
        return {};
      }),
    },
    skills: {
      import: protectedApi.skills.import.handler(({ context, input }) =>
        importSkill(botServices, context.userId, input, skillTransport),
      ),
      list: protectedApi.skills.list.handler(({ context, input }) =>
        listSkills(db, context.userId, input.workspaceId),
      ),
      create: protectedApi.skills.create.handler(({ context, input }) =>
        createSkill(botServices, context.userId, input),
      ),
      update: protectedApi.skills.update.handler(({ context, input }) =>
        updateSkill(botServices, context.userId, input),
      ),
      remove: protectedApi.skills.remove.handler(async ({ context, input }) => {
        await removeSkill(botServices, context.userId, input.skillId);
        return {};
      }),
    },
    approvals: {
      quickDecide: protectedApi.approvals.quickDecide.handler(({ context, input }) =>
        decideApproval(botServices, context.userId, input, { shortcut: true }),
      ),
      listWorkspace: protectedApi.approvals.listWorkspace.handler(({ context, input }) =>
        listWorkspaceApprovals(db, context.userId, input),
      ),
      listRun: protectedApi.approvals.listRun.handler(({ context, input }) =>
        listRunApprovals(db, context.userId, input.runId),
      ),
      list: protectedApi.approvals.list.handler(({ context, input }) =>
        listApprovals(db, context.userId, input.botId),
      ),
      get: protectedApi.approvals.get.handler(({ context, input }) =>
        getApproval(db, context.userId, input.approvalId),
      ),
      decide: protectedApi.approvals.decide.handler(({ context, input }) =>
        decideApproval(botServices, context.userId, input),
      ),
    },
    approvalRules: {
      list: protectedApi.approvalRules.list.handler(({ context, input }) =>
        listApprovalRules(db, context.userId, input.workspaceId),
      ),
      upsert: protectedApi.approvalRules.upsert.handler(({ context, input }) =>
        upsertApprovalRule(botServices, context.userId, input),
      ),
      remove: protectedApi.approvalRules.remove.handler(async ({ context, input }) => {
        await removeApprovalRule(botServices, context.userId, input.ruleId);
        return {};
      }),
    },
  };
}
