import { lessonText, reviewBot, sensitiveNote } from "./bot-review.js";
import { createHash } from "node:crypto";
import { implement, ORPCError } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import {
  redactSecrets,
  type SkillRegistry,
  type BotService,
  type IdGeneratorPort,
  type ClockPort,
} from "@kipivo/core";
import type {
  Bot,
  BotMemory,
  BotMemorySuggestion,
  BotTemplate,
  BotThreadEdit,
} from "@kipivo/protocol/domain";
import {
  botMemoryKey,
  type BotLessonSave,
  type BotMemoryFilter,
  type BotMemorySave,
  type BotMemoryDecision,
  type BotMemoryPreview,
} from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";

type Scope = Pick<BotThreadEdit, "workspaceId" | "botId">;
type Options = {
  storage: SqliteStorage;
  skills: Pick<SkillRegistry, "listSummaries">;
  botService: Pick<BotService, "create" | "isBotBusy" | "isBusy">;
  clock: Pick<ClockPort, "nowIso">;
  ids: IdGeneratorPort;
};
export function botTemplates(language: "en" | "zh" = "en"): BotTemplate[] {
  const zh = language === "zh";
  return [
    {
      id: "assistant",
      name: zh ? "日常助手" : "Assistant",
      avatar: "A",
      instructions: zh
        ? "简洁回答，遇到不明确的要求先提问。"
        : "Answer concisely and ask for clarification when needed.",
    },
    {
      id: "reviewer",
      name: zh ? "代码审查" : "Code reviewer",
      avatar: "R",
      instructions: zh
        ? "优先指出缺陷和回归风险，引用文件与行号，给出验证步骤。"
        : "Prioritize bugs and regressions. Cite files and line numbers and suggest verification steps.",
    },
    {
      id: "writer",
      name: zh ? "写作搭档" : "Writing partner",
      avatar: "W",
      instructions: zh
        ? "保留作者意图，精简表达，标注待核实的事实。"
        : "Keep the author's intent, simplify prose, and flag facts to verify.",
    },
    {
      id: "researcher",
      name: zh ? "资料研究" : "Research assistant",
      avatar: "S",
      instructions: zh
        ? "区分证据和推测，列出信息来源与未解决的问题。"
        : "Separate evidence from inference. List sources and unresolved questions.",
    },
  ];
}

// Only infer preferences from the user's own explicit statements. Never mine model answers or files.
export function memoryCandidate(question: string, projectScoped = false) {
  const text = question.trim();
  if (
    text.length > 512 ||
    /[\r\n?？]|(?:password|token|secret|api[-_ ]?key|密码|密钥|令牌|\[redacted\])/iu.test(text)
  )
    return;
  // Explicit project decisions require exactly one folder. Keep the subject
  // (e.g. "Testing") available as the conflict key instead of "Decision".
  const decision = text.match(
    /^(?:项目决策|项目约定|项目决定|project (?:decision|convention))\s*[:：]\s*(.+)$/iu,
  );
  if (decision && !projectScoped) return;
  const habit = text.match(/^(?:工作习惯|工作流程|my workflow|my working style)\s*[:：]\s*(.+)$/iu);
  const match = text.match(
    /^(?:(?:请)?(?:记住|记下)(?:这点|以下偏好)?[，,：:\s]*|(?:please\s+)?remember(?:\s+that)?[,: ]+)(.+)$/iu,
  );
  const candidate =
    decision?.[1] ??
    habit?.[1] ??
    match?.[1] ??
    (/^(?:我(?:更)?(?:偏好|习惯|喜欢)|(?:以后|今后)(?:都|请)|I (?:prefer|always use) |always (?:use|reply|respond) )/iu.test(
      text,
    )
      ? text
      : undefined);
  if (!candidate?.trim() || redactSecrets(candidate) !== candidate) return;
  return candidate.trim();
}

export class BotLibraryService {
  private readonly store: SqliteStorage["botLibrary"];
  constructor(private readonly options: Options) {
    this.store = options.storage.botLibrary;
  }
  private bot(scope: Scope, includeDisabled = false) {
    const bot = this.options.storage.bots.get(scope.workspaceId, scope.botId);
    if (!bot) throw new ORPCError("NOT_FOUND");
    if (bot.disabled && !includeDisabled)
      throw new ORPCError("CONFLICT", { message: "BOT_DISABLED" });
    return bot;
  }
  copy(scope: Scope & { name: string }) {
    const { avatar, instructions, modelProfile, environment, skills } = this.bot(scope, true);
    return this.options.botService.create({
      name: scope.name,
      avatar,
      instructions,
      modelProfile,
      environment,
      skills,
    });
  }
  private pause(bot: Bot, threadId?: string) {
    const { storage } = this.options;
    for (const plan of storage.botPlans.list({ workspaceId: bot.workspaceId, botId: bot.id })) {
      if (!plan.paused && (!threadId || plan.threadId === threadId))
        storage.botPlans.pause(plan, "manual");
    }
    storage.botJobs.pauseScope(bot, threadId);
    storage.botAutomations.pauseScope(bot, threadId);
    if (!threadId) storage.botKnowledge.pauseBot(bot);
  }
  private stop(scope: Scope & { confirm: true }) {
    if (scope.confirm !== true) throw new ORPCError("PRECONDITION_FAILED");
    const bot = this.bot(scope, true);
    if (
      this.options.botService.isBotBusy(bot.id) ||
      this.options.storage.bots.hasActiveRun(bot.workspaceId)
    )
      throw new ORPCError("CONFLICT", { message: "BOT_BUSY" });
    this.pause(bot);
    return bot;
  }
  disable(scope: Scope & { confirm: true }) {
    return this.options.storage.runInTransaction(() => {
      const bot = this.stop(scope);
      this.store.setDisabled(bot, true);
      return this.bot(scope, true);
    });
  }
  enable(scope: Scope) {
    this.store.setDisabled(this.bot(scope, true), false);
    return this.bot(scope);
  }
  remove(scope: Scope & { confirm: true }) {
    return this.options.storage.runInTransaction(() => this.store.remove(this.stop(scope)));
  }
  threads(input: Scope & { query?: string; archived?: boolean }) {
    return this.store.threads(this.bot(input), input);
  }
  editThread(input: BotThreadEdit) {
    return this.options.storage.runInTransaction(() => {
      const bot = this.bot(input);
      if (input.archived && this.options.botService.isBusy(bot.id, input.threadId))
        throw new ORPCError("CONFLICT", { message: "BOT_BUSY" });
      const edited = this.store.editThread(bot, {
        ...input,
        title: input.title && redactSecrets(input.title),
      });
      if (!edited) throw new ORPCError("NOT_FOUND");
      if (input.archived) this.pause(bot, input.threadId);
      return edited;
    });
  }
  private suggestions(bot: Bot, turnId?: string) {
    const result: BotMemorySuggestion[] = [];
    const seen = new Set<string>();
    for (const row of this.store.candidates(bot, turnId)) {
      const projects: string[] = JSON.parse(row.projects);
      const text = memoryCandidate(row.question, projects.length === 1);
      if (!text || this.store.archived(bot, row.threadId)) continue;
      // Ambiguous multi-folder statements never become global suggestions.
      if (
        projects.length > 1 ||
        (projects.length && !bot.folders.some((f) => f.id === projects[0]))
      )
        continue;
      const fingerprint = JSON.stringify([projects[0] ?? null, text]);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      result.push({
        key: botMemoryKey(text),
        workspaceId: bot.workspaceId,
        botId: bot.id,
        turnId: row.turnId,
        threadId: row.threadId,
        text,
        projectId: projects[0] ?? null,
        updatedAt: row.updatedAt,
      });
    }
    return result;
  }
  review(input: Scope & { projectId?: string }) {
    const bot = this.bot(input);
    if (input.projectId && !bot.folders.some((f) => f.id === input.projectId))
      throw new ORPCError("NOT_FOUND");
    return reviewBot(
      this.options.storage,
      bot,
      this.options.skills.listSummaries(),
      input.projectId,
    ).report;
  }
  repeatDraft(input: Scope & { projectId: string; runId: string }) {
    const bot = this.bot(input);
    const draft = reviewBot(this.options.storage, bot, [], input.projectId).drafts.get(input.runId);
    if (!draft) throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_REPEAT_STALE" });
    return draft;
  }
  lessonRuns(input: Scope & { projectId?: string }) {
    return this.store.lessonRuns(this.bot(input), input.projectId);
  }
  lessonDraft(input: Scope & { runId: string }) {
    const bot = this.bot(input);
    const source = this.store.lessonRuns(bot, undefined, input.runId)[0];
    if (!source) throw new ORPCError("NOT_FOUND", { message: "BOT_LESSON_UNAVAILABLE" });
    const run = this.options.storage.getRun(source.runId)!;
    const text = lessonText(run.summary ?? "");
    const digest = createHash("sha256")
      .update(JSON.stringify([bot.workspaceId, bot.id, source, run.version, run.executionId, text]))
      .digest("hex");
    return { ...source, text, digest };
  }
  saveLesson(input: BotLessonSave) {
    return this.options.storage.runInTransaction(() => {
      const draft = this.lessonDraft(input);
      if (input.confirm !== true || draft.digest !== input.digest)
        throw new ORPCError("PRECONDITION_FAILED", { message: "BOT_LESSON_STALE" });
      const bot = this.bot(input);
      return this.writeMemory(
        bot,
        {
          workspaceId: bot.workspaceId,
          botId: bot.id,
          projectId: draft.projectId,
          key: input.key,
          text: input.text,
        },
        undefined,
        draft.runId,
      );
    });
  }
  memories(input: BotMemoryFilter) {
    const bot = this.bot(input);
    const query = input.query?.normalize("NFKC").toLowerCase();
    const matches = (item: Pick<BotMemory, "projectId" | "key" | "text">) =>
      (input.projectId === undefined || item.projectId === input.projectId) &&
      (!query ||
        [item.key, item.text].some((value) =>
          value?.normalize("NFKC").toLowerCase().includes(query),
        ));
    const notes = this.store.memories(bot);
    const existing = new Set(notes.map((item) => JSON.stringify([item.projectId, item.text])));
    const memories = notes.filter(
      (item) =>
        matches(item) &&
        (!input.source ||
          input.source === (item.sourceRunId ? "run" : item.sourceTurnId ? "chat" : "manual")),
    );
    const suggestions =
      input.source && input.source !== "chat"
        ? []
        : this.suggestions(bot).filter(
            (item) => matches(item) && !existing.has(JSON.stringify([item.projectId, item.text])),
          );
    return { memories, suggestions };
  }

  memoryPreview(input: BotMemoryPreview) {
    const bot = this.bot(input);
    if (input.projectIds.some((id) => !bot.folders.some((f) => f.id === id)))
      throw new ORPCError("NOT_FOUND");
    return this.store.preview(bot, input.projectIds, input.query);
  }

  memorySource(input: Scope & { id: string }) {
    const bot = this.bot(input);
    const note = this.store.memories(bot).find((item) => item.id === input.id);
    if (!note) throw new ORPCError("NOT_FOUND");
    const source = note.sourceRunId ?? note.sourceTurnId;
    if (!source) return null;
    const turn = this.options.storage.bots.find(bot, note.sourceRunId ? "run_id" : "id", source);
    const projects = turn?.projectIds ?? [];
    if (
      !turn ||
      (note.projectId === null
        ? projects.length !== 0
        : projects.length !== 1 ||
          projects[0] !== note.projectId ||
          !bot.folders.some((f) => f.id === note.projectId))
    )
      throw new ORPCError("NOT_FOUND");
    const thread = this.store.threads(bot, { threadId: turn.threadId })[0];
    if (!thread) throw new ORPCError("NOT_FOUND");
    return {
      turnId: turn.id,
      threadId: turn.threadId,
      question: turn.question,
      title: thread.title,
      createdAt: turn.createdAt,
    };
  }

  saveMemory(input: BotMemorySave) {
    return this.options.storage.runInTransaction(() => this.writeMemory(this.bot(input), input));
  }

  private writeMemory(bot: Bot, input: BotMemorySave, sourceTurnId?: string, sourceRunId?: string) {
    const { projectId, id, replace } = input;
    if (projectId !== null && !bot.folders.some((f) => f.id === projectId))
      throw new ORPCError("NOT_FOUND");
    const notes = this.store.memories(bot);
    const edited = id ? notes.find((item) => item.id === id) : undefined;
    if (
      id &&
      (!edited ||
        (edited.projectId !== null && !bot.folders.some((f) => f.id === edited.projectId)))
    )
      throw new ORPCError("NOT_FOUND");
    if ((edited?.sourceTurnId || edited?.sourceRunId) && edited.projectId !== projectId)
      throw new ORPCError("BAD_REQUEST", { message: "BOT_MEMORY_SOURCE_SCOPE" });
    const stale = () => new ORPCError("CONFLICT", { message: "BOT_MEMORY_STALE" });
    if (input.version !== undefined && input.version !== edited?.version) throw stale();
    const text = redactSecrets(input.text.trim());
    if (
      (sourceRunId || edited?.sourceRunId) &&
      (text !== input.text.trim() ||
        sensitiveNote.test(text) ||
        sensitiveNote.test(input.key ?? ""))
    )
      throw new ORPCError("BAD_REQUEST", { message: "BOT_LESSON_SENSITIVE" });
    const key = botMemoryKey(text, input.key ?? edited?.key ?? undefined);
    if (!text || text.length > 512 || (input.key && (!key || redactSecrets(key) !== key)))
      throw new ORPCError("BAD_REQUEST");
    const scoped = notes.filter((item) => item.projectId === projectId);
    const same = scoped.find((item) => item.text === text);
    if (same && (sourceRunId || (id && same.id !== id)))
      throw new ORPCError("CONFLICT", { message: "BOT_MEMORY_DUPLICATE" });
    if (same && (!id || same.key === key)) {
      if (replace) throw stale();
      return same;
    }
    const keyed = key ? scoped.find((item) => item.key === key) : undefined;
    // An edit cannot implicitly collapse two distinct rows. Replace one entry at a time.
    if (keyed && edited && edited.id !== keyed.id)
      throw new ORPCError("CONFLICT", { message: "BOT_MEMORY_DUPLICATE" });
    const conflict = keyed ?? (edited?.key ? edited : undefined);
    if (conflict && !replace) throw new ORPCError("CONFLICT", { message: "BOT_MEMORY_CONFLICT" });
    if (
      replace &&
      (replace.confirm !== true ||
        replace.id !== conflict?.id ||
        replace.version !== conflict.version)
    )
      throw stale();
    const target = edited ?? keyed;
    const now = this.options.clock.nowIso();
    const memory: BotMemory = {
      id: target?.id ?? this.options.ids.next("memo"),
      workspaceId: bot.workspaceId,
      botId: bot.id,
      projectId,
      key,
      text,
      sourceTurnId: sourceTurnId ?? edited?.sourceTurnId ?? null,
      sourceRunId: sourceRunId ?? edited?.sourceRunId ?? null,
      version: (target?.version ?? 0) + 1,
      createdAt: target?.createdAt ?? now,
      updatedAt: now,
    };
    if (!this.store.save(memory, !!target)) throw stale();
    return memory;
  }
  removeMemory(input: Scope & { id: string }) {
    if (!this.store.removeMemory(this.bot(input), input.id)) throw new ORPCError("NOT_FOUND");
    return true;
  }
  decideMemory(input: BotMemoryDecision) {
    return this.options.storage.runInTransaction(() => {
      const bot = this.bot(input);
      const item = this.suggestions(bot, input.turnId)[0];
      if (!item) throw new ORPCError("NOT_FOUND");
      if (input.accept)
        this.writeMemory(
          bot,
          { ...item, key: item.key ?? undefined, replace: input.replace },
          item.turnId,
        );
      this.store.decide(input.turnId, input.accept);
      this.options.storage.assistant.discardCandidate(bot, input.turnId);
      return true;
    });
  }
}
export function createBotLibraryRouter(options: Options) {
  const service = new BotLibraryService(options);
  const api = implement(coreContract.botLibrary);
  return api.router({
    quickAccess: api.quickAccess.handler(() =>
      options.storage.botLibrary.quickAccess(options.clock.nowIso()),
    ),
    templates: api.templates.handler(({ input }) => botTemplates(input.language)),
    copy: api.copy.handler(({ input }) => service.copy(input)),
    disable: api.disable.handler(({ input }) => service.disable(input)),
    enable: api.enable.handler(({ input }) => service.enable(input)),
    remove: api.remove.handler(({ input }) => service.remove(input)),
    threads: api.threads.handler(({ input }) => service.threads(input)),
    editThread: api.editThread.handler(({ input }) => service.editThread(input)),
    memoryPreview: api.memoryPreview.handler(({ input }) => service.memoryPreview(input)),
    memorySource: api.memorySource.handler(({ input }) => service.memorySource(input)),
    review: api.review.handler(({ input }) => service.review(input)),
    repeatDraft: api.repeatDraft.handler(({ input }) => service.repeatDraft(input)),
    lessonRuns: api.lessonRuns.handler(({ input }) => service.lessonRuns(input)),
    lessonDraft: api.lessonDraft.handler(({ input }) => service.lessonDraft(input)),
    saveLesson: api.saveLesson.handler(({ input }) => service.saveLesson(input)),
    memories: api.memories.handler(({ input }) => service.memories(input)),
    saveMemory: api.saveMemory.handler(({ input }) => service.saveMemory(input)),
    removeMemory: api.removeMemory.handler(({ input }) => service.removeMemory(input)),
    decideMemory: api.decideMemory.handler(({ input }) => service.decideMemory(input)),
  });
}
