import { setTimeout as delay } from "node:timers/promises";
import { profileIdentity, type ProviderRegistry } from "../adapters/provider-config.js";
import { profileToPiModel, requestBotModel } from "../shared/pi-model.js";
import { digest } from "../shared/text-safety.js";
import type { BotStudio } from "./bot-studio.js";
import {
  buildAnswerContext,
  collectSources,
  type AnswerSources,
  type AnswerInput,
} from "./bot-answer-context.js";
import { replyLocale } from "./chat-language/input.js";
import { createBotChatTools } from "./bot-chat-tools.js";
import type { BotChatToolContext, BotChatAutomationPort } from "./chat-tools/types.js";
import { weatherRecovery } from "./chat-tools/weather-recovery.js";
import type { BotPi } from "./bot-pi.js";

type AnswerOptions = AnswerSources & {
  pi?: BotPi;
  registry: ProviderRegistry;
  studio: BotStudio;
  automations?: () => BotChatAutomationPort | undefined;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
};

function selectModel(
  { registry, studio }: AnswerOptions,
  {
    modelProfile,
    modelRevision,
    fallback,
    bot,
    question,
    autoRoute,
    search,
    smartSearch,
    attachments,
    projects,
  }: AnswerInput,
) {
  const chosen =
    modelProfile ??
    studio.route(
      bot,
      question,
      !!autoRoute && !search && !smartSearch && !attachments && projects.length <= 1,
    );
  const pool = registry.getPoolSnapshot();
  const lookup = (name: string) => {
    const profile = pool.listProfiles().find((p) => p.name === name);
    if (!profile) throw new Error("BOT_PROFILE_NOT_FOUND");
    return profile;
  };
  const resolve = (name: string) => {
    const profile = lookup(name);
    const apiKey = registry.resolveApiKeyForProfile(profile);
    if (!apiKey) throw new Error("BOT_KEY_REQUIRED");
    return { profile, apiKey, model: profileToPiModel(profile) };
  };
  const initial = resolve(chosen);
  if (modelRevision && profileIdentity(initial.profile) !== modelRevision)
    throw new Error("BOT_MODEL_CHANGED");

  // Verify consent before the first call, but fetch the backup credential only if needed.
  if (fallback && profileIdentity(lookup(fallback.modelProfile)) !== fallback.modelRevision)
    throw new Error("BOT_MODEL_CHANGED");
  return { chosen, pool, resolve, initial };
}

function toolContext(
  options: AnswerOptions,
  input: AnswerInput,
  forPreview = false,
): BotChatToolContext {
  const targetThreadId = input.targetThreadId ?? input.threadId;
  return {
    workspaceId: input.bot.workspaceId,
    locale: replyLocale(input.question, input.history, input.uiLocale),
    botId: input.bot.id,
    threadId: forPreview ? (input.threadId ?? "__pending__") : targetThreadId,
    allowPendingThread: !input.threadId,
    allowScheduleCreate: !input.initiatedBy,
    automations: options.automations?.(),
    fetchImpl: options.fetchImpl,
    nowMs: options.nowMs,
  };
}

async function prepare(options: AnswerOptions, input: AnswerInput, forPreview = false) {
  const { registry } = options;
  const { contextDigest, bot, signal: stop, threadId } = input;
  const selection = selectModel(options, input);
  const { chosen, pool, initial } = selection;
  const { model } = initial;
  const { terms, hits } = await collectSources(options, input);
  const allowTools =
    input.initiatedBy !== "job" &&
    !input.search &&
    !input.smartSearch &&
    hits.length === 0 &&
    !input.attachments?.length;
  const extensions =
    allowTools && !input.disableExtensions && (forPreview || input.requestId) && options.pi
      ? options.pi.group(
          { workspaceId: bot.workspaceId, botId: bot.id },
          input.requestId ?? "preview",
          input.initiatedBy === "automation" ? input.question : undefined,
        )
      : undefined;
  // A fallback can draft a task. Bind it to the profile making the tool call.
  const routeProfile = { name: chosen };
  const catalog = createBotChatTools(
    allowTools
      ? { ...toolContext(options, input, forPreview), activeProfile: () => routeProfile.name }
      : undefined,
    extensions,
  );
  const { context, scope, hasImages, markUsed, preview } = buildAnswerContext(options, input, {
    model,
    terms,
    hits,
    tools: catalog.tools,
    toolGuidance: catalog.guidance,
  });
  // Search can yield while the user edits a profile in another window.
  if (registry.getPoolSnapshot() !== pool) throw new Error("BOT_MODEL_CHANGED");
  stop?.throwIfAborted();
  const chars = JSON.stringify(context).length;
  const revision = () =>
    digest(
      bot.workspaceId,
      bot.id,
      threadId,
      profileIdentity(initial.profile),
      input.uiLocale,
      scope,
      ...(extensions?.tools.length
        ? [
            extensions.tools,
            options.pi
              ?.catalog({ workspaceId: bot.workspaceId, botId: bot.id })
              .map((s) => s.grant),
          ]
        : []),
      context.systemPrompt,
      context.messages.map((m) => [m.role, m.content]),
    );
  if (contextDigest && contextDigest !== revision()) throw new Error("BOT_REQUEST_CONFLICT");
  const references = hits.map(({ projectId, projectName, path, line, revision }) => ({
    projectId,
    projectName,
    path,
    line,
    revision,
  }));

  return {
    selection,
    routeProfile,
    catalog,
    context,
    chars,
    references,
    hasImages,
    markUsed,
    preview: () => ({
      ...preview(),
      digest: revision(),
      profile: chosen,
      model: model.id,
      origin: new URL(model.baseUrl).origin,
      chars,
      references,
    }),
  };
}

async function send(
  { registry, studio, folders }: AnswerOptions,
  input: AnswerInput,
  prepared: Awaited<ReturnType<typeof prepare>>,
) {
  const { bot, projects, modelProfile, signal: stop, contextDigest, onText } = input;
  const {
    selection: { pool, resolve, initial },
    context,
    chars,
    references,
    hasImages,
    markUsed,
  } = prepared;
  if (registry.getPoolSnapshot() !== pool) throw new Error("BOT_MODEL_CHANGED");
  stop?.throwIfAborted();
  const timeout = AbortSignal.timeout(90000);
  const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;

  const shortcut =
    !input.initiatedBy && context.tools?.length
      ? await prepared.catalog.answerShortcut(input.question, signal)
      : undefined;
  if (shortcut && "answer" in shortcut) return { answer: shortcut.answer, references: [] };
  const route =
    shortcut?.kind === "not_found"
      ? weatherRecovery(context, prepared.catalog.execute, shortcut.location)
      : { context, executeTool: prepared.catalog.execute };

  // Share the existing single retry and deadline. An explicit fallback
  // replaces the retry target and never adds a third provider call.
  for (let attempt = 0; ; attempt++) {
    if (attempt) {
      await delay(800, undefined, { signal: stop });
      if (signal.aborted) throw new Error("BOT_MODEL_TIMEOUT");
      const current = studio.bot({ workspaceId: bot.workspaceId, botId: bot.id });
      if (registry.getPoolSnapshot() !== pool || current.modelProfile !== bot.modelProfile)
        throw new Error("BOT_ROUTE_STALE");
      if (projects.some((p) => !current.folders.some((f) => f.id === p.id) || !folders.valid(p)))
        throw new Error("PROJECT_NOT_FOUND");
    }
    const target = attempt
      ? resolve(input.fallback?.modelProfile ?? modelProfile ?? bot.modelProfile)
      : initial;
    prepared.routeProfile.name = target.profile.name;
    if (hasImages) target.model.input = ["text", "image"];
    const charge = studio.start(bot, target.profile, {
      projectId: projects.length === 1 ? projects[0]!.id : null,
      kind: "chat",
      chars,
    });
    try {
      if (!attempt) markUsed();
      const result = await requestBotModel(target.model, {
        ...route,
        apiKey: target.apiKey,
        signal,
        onText,
      });
      charge(result.usage, result.answer.length);
      if (result.error) {
        if (!attempt && result.retry && !contextDigest) continue;
        throw new Error(result.error);
      }
      return {
        answeredBy: target.profile.name,
        answer: result.answer.slice(0, 12000),
        references,
      };
    } finally {
      charge();
    }
  }
}

export function createBotAnswer(options: AnswerOptions) {
  return {
    async preview(input: AnswerInput) {
      return (await prepare(options, input, true)).preview();
    },
    async answer(input: AnswerInput) {
      return send(options, input, await prepare(options, input, false));
    },
  };
}
