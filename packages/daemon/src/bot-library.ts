import { implement, ORPCError } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotService, type IdGeneratorPort, type ClockPort } from "@kipivo/core";
import type {
  Bot,
  BotMemory,
  BotMemorySuggestion,
  BotTemplate,
  BotThreadEdit,
} from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";

type Scope = Pick<BotThreadEdit, "workspaceId" | "botId">;
type Options = {
  storage: SqliteStorage;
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
export function memoryCandidate(question: string) {
  const text = question.trim();
  if (
    text.length > 512 ||
    /[\r\n?？]|(?:password|token|secret|api[-_ ]?key|密码|密钥|令牌|\[redacted\])/iu.test(text)
  )
    return;
  const match = text.match(
    /^(?:(?:请)?(?:记住|记下)(?:这点|以下偏好)?[，,：:\s]*|(?:please\s+)?remember(?:\s+that)?[,: ]+)(.+)$/iu,
  );
  const candidate =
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
    for (const row of this.store.candidates(bot, turnId)) {
      const text = memoryCandidate(row.question);
      if (!text || this.store.archived(bot, row.threadId)) continue;
      const projects: string[] = JSON.parse(row.projects);
      // Ambiguous multi-folder statements never become global suggestions.
      if (
        projects.length > 1 ||
        (projects.length && !bot.folders.some((f) => f.id === projects[0]))
      )
        continue;
      result.push({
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
  memories(scope: Scope) {
    const bot = this.bot(scope);
    return { memories: this.store.memories(bot), suggestions: this.suggestions(bot) };
  }
  saveMemory(input: Scope & { id?: string; text: string; projectId: string | null }) {
    const bot = this.bot(input);
    if (input.projectId !== null && !bot.folders.some((f) => f.id === input.projectId))
      throw new ORPCError("NOT_FOUND");
    const memory: BotMemory = {
      id: input.id ?? this.options.ids.next("memo"),
      workspaceId: bot.workspaceId,
      botId: bot.id,
      projectId: input.projectId,
      text: redactSecrets(input.text),
      updatedAt: this.options.clock.nowIso(),
    };
    if (!this.store.save(memory, !!input.id)) throw new ORPCError("NOT_FOUND");
    return memory;
  }
  removeMemory(input: Scope & { id: string }) {
    if (!this.store.removeMemory(this.bot(input), input.id)) throw new ORPCError("NOT_FOUND");
    return true;
  }
  decideMemory(input: Scope & { turnId: string; accept: boolean }) {
    return this.options.storage.runInTransaction(() => {
      const item = this.suggestions(this.bot(input), input.turnId)[0];
      if (!item) throw new ORPCError("NOT_FOUND");
      this.store.decide(input.turnId, input.accept);
      if (input.accept) this.saveMemory(item);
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
    memories: api.memories.handler(({ input }) => service.memories(input)),
    saveMemory: api.saveMemory.handler(({ input }) => service.saveMemory(input)),
    removeMemory: api.removeMemory.handler(({ input }) => service.removeMemory(input)),
    decideMemory: api.decideMemory.handler(({ input }) => service.decideMemory(input)),
  });
}
