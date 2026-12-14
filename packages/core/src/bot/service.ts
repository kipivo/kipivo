import type {
  Bot,
  BotConfig,
  BotFolder,
  BotHistoryEntry,
  BotQuestion,
  BotTurn,
} from "@kipivo/protocol/domain";
import type { CommandBody } from "@kipivo/protocol/client";
import type { BotAnswerPort, BotFolderPort, BotRepository } from "../ports/bot.js";
import type { HashPort, ClockPort, IdGeneratorPort, StoragePort } from "../ports/index.js";
import type { KipivoCoreEngine } from "../engine/index.js";
import { redactSecrets } from "../policy/index.js";

interface BotDependencies {
  store: BotRepository;
  storage: Pick<StoragePort, "runInTransaction"> & {
    readonly workspaces: Pick<StoragePort["workspaces"], "insert">;
    readonly projects: Pick<StoragePort["projects"], "insert">;
    readonly runs: Pick<StoragePort["runs"], "get">;
    readonly tasks: Pick<StoragePort["tasks"], "get">;
  };
  folders: BotFolderPort;
  pauseFolder: (workspaceId: string, botId: string, projectId: string) => void;
  modelProfile: (name?: string) => string;
  engine: Pick<KipivoCoreEngine, "commitCommands" | "flushOutbox" | "skills">;
  model: BotAnswerPort;
  clock: ClockPort;
  hash: HashPort;
  ids: IdGeneratorPort;
  runnerAvailable: () => boolean;
}

type Scope = Pick<BotQuestion, "workspaceId" | "botId">;
export class BotService {
  readonly #deps: BotDependencies;
  readonly #busy = new Set<string>();
  constructor(deps: BotDependencies) {
    this.#deps = deps;
  }

  isBotBusy(botId: string) {
    return [...this.#busy].some((key) => JSON.parse(key)[0] === botId);
  }
  isBusy(botId: string, threadId: string) {
    return this.#busy.has(JSON.stringify([botId, threadId]));
  }

  #folder(bot: Bot, projectId: string) {
    const folder = bot.folders.find((p) => p.id === projectId);
    if (!folder) throw new Error("PROJECT_NOT_FOUND");
    return folder;
  }
  #requireIdle(bot: Bot, projectId?: string) {
    if (this.#deps.store.hasActiveRun(bot.workspaceId, projectId)) throw new Error("BOT_BUSY");
  }
  #settings(input: BotConfig) {
    const skills = [...new Set(input.skills ?? [])];
    const available = this.#deps.engine.skills.listSummaries();
    if (skills.some((name) => !available.some((s) => s.name === name)))
      throw new Error("BOT_SKILL_NOT_FOUND");
    return {
      name: redactSecrets(input.name),
      avatar: redactSecrets(input.avatar ?? ""),
      instructions: redactSecrets(input.instructions ?? ""),
      skills,
      modelProfile: this.#deps.modelProfile(input.modelProfile),
      environment: input.environment ?? "local",
    };
  }
  resolve({ workspaceId, botId }: Scope) {
    const bot = this.#deps.store.get(workspaceId, botId);
    if (!bot) throw new Error("BOT_NOT_FOUND");
    if (bot.disabled) throw new Error("BOT_DISABLED");
    return bot;
  }
  create(input: BotConfig) {
    const { ids, clock, storage, store } = this.#deps;
    const bot: Bot = {
      ...this.#settings(input),
      id: ids.next("bot"),
      workspaceId: ids.next("ws"),
      createdAt: clock.nowIso(),
      memory: "",
      folders: [],
    };
    storage.runInTransaction(() => {
      storage.workspaces.insert({
        id: bot.workspaceId,
        name: bot.name,
        createdAt: bot.createdAt,
        updatedAt: bot.createdAt,
        version: 1,
      });
      store.insert(bot);
    });
    return bot;
  }
  update(input: Scope & Partial<BotConfig> & { expectedSkills?: string[] }) {
    const bot = this.resolve(input);
    if (input.expectedSkills && JSON.stringify(bot.skills) !== JSON.stringify(input.expectedSkills))
      throw new Error("BOT_SKILLS_STALE");
    this.#requireIdle(bot);
    const updated = {
      ...bot,
      ...this.#settings({
        name: input.name ?? bot.name,
        avatar: input.avatar ?? bot.avatar,
        instructions: input.instructions ?? bot.instructions,
        skills: input.skills ?? bot.skills,
        environment: input.environment ?? bot.environment,
        modelProfile: input.modelProfile ?? bot.modelProfile,
      }),
    };
    this.#deps.store.update(updated);
    return updated;
  }
  bind(input: Scope & { rootPath: string; name?: string; access: BotFolder["access"] }) {
    const { storage, store, ids, clock, folders } = this.#deps;
    return storage.runInTransaction(() => {
      const bot = this.resolve(input);
      if (bot.folders.length >= 32) throw new Error("BOT_FOLDER_LIMIT");
      const folder = folders.inspect(input.rootPath, bot.folders);
      const now = clock.nowIso();
      // A re-grant gets a new project identity. Old tasks and plans stay detached.
      const project = {
        ...folder,
        id: ids.next("proj"),
        workspaceId: bot.workspaceId,
        name: redactSecrets(input.name ?? folder.name),
        createdAt: now,
        updatedAt: now,
        version: 1,
      };
      storage.projects.insert(project);
      store.bind(bot, project.id, input.access);
      return this.resolve(input);
    });
  }
  access(input: Scope & { projectId: string; access: BotFolder["access"] }) {
    const bot = this.resolve(input);
    const project = this.#folder(bot, input.projectId);
    this.#requireIdle(bot, project.id);
    if (!this.#deps.folders.valid(project)) throw new Error("BOT_FOLDER_INVALID");
    this.#deps.store.access(bot, project.id, input.access);
    return this.resolve(input);
  }
  unbind(input: Scope & { projectId: string }) {
    return this.#deps.storage.runInTransaction(() => {
      const bot = this.resolve(input);
      const project = this.#folder(bot, input.projectId);
      this.#requireIdle(bot, project.id);
      this.#deps.pauseFolder(bot.workspaceId, bot.id, project.id);
      this.#deps.store.unbind(bot, project.id);
      return this.resolve(input);
    });
  }
  remember(input: Scope & { memory: string }) {
    const bot = { ...this.resolve(input), memory: redactSecrets(input.memory) };
    this.#deps.store.update(bot);
    return bot;
  }

  history(input: Scope & { threadId: string; before?: string }): BotHistoryEntry[] {
    const bot = this.resolve(input);
    return this.#deps.store.history(bot, input.threadId, input.before).map((turn) => {
      if (!turn.runId) return turn;
      const run = this.#deps.storage.runs.get(turn.runId);
      if (!run || run.workspaceId !== bot.workspaceId) return turn;
      const { id, projectId, environment, status, version, updatedAt, summary, lastCheck } = run;
      return {
        ...turn,
        run: { id, projectId, environment, status, version, updatedAt, summary, lastCheck },
      };
    });
  }

  prepare(input: BotQuestion) {
    const bot = this.resolve(input);
    const { store } = this.#deps;
    const { modelProfile, modelRevision, fallback } = input;
    // A reviewed context authorizes exactly one provider. Switching requires
    // an explicit pair of distinct, revision-pinned targets.
    if (
      fallback &&
      (!modelProfile ||
        !modelRevision ||
        input.contextDigest ||
        fallback.modelProfile === modelProfile ||
        fallback.modelRevision === modelRevision)
    )
      throw new Error("BOT_ROUTE_CONFLICT");
    if ((modelProfile && input.autoRoute) || (modelRevision && !modelProfile))
      throw new Error("BOT_ROUTE_CONFLICT");
    const question = redactSecrets(input.question);
    const search = input.search && redactSecrets(input.search);
    const projectIds = [...new Set(input.projectIds ?? bot.folders.map((p) => p.id))].sort();
    const projects = projectIds.map((id) => this.#folder(bot, id));
    if (input.threadId && store.archived(bot, input.threadId)) throw new Error("THREAD_ARCHIVED");
    if ((search || input.smartSearch) && !projects.length) throw new Error("BOT_FOLDER_REQUIRED");
    const history = input.threadId ? this.history({ ...input, threadId: input.threadId }) : [];
    if (input.threadId && !history.length) throw new Error("THREAD_NOT_FOUND");
    const scoped = history.filter(
      (t) =>
        t.projectIds?.every((id) => projectIds.includes(id)) &&
        (!t.run || projectIds.includes(t.run.projectId)),
    );
    return {
      bot,
      projects,
      history: scoped,
      threadId: input.threadId,
      attachments: input.attachments,
      autoRoute: input.autoRoute,
      modelProfile,
      modelRevision,
      fallback,
      question,
      uiLocale: input.uiLocale,
      search,
      smartSearch: input.smartSearch,
    };
  }

  // Commit both messages together after the model and any reviewed chat tools complete.
  async ask(
    input: BotQuestion & { initiatedBy?: "job" | "automation"; disableExtensions?: boolean },
    onText?: (partial: string) => void,
    signal?: AbortSignal,
  ): Promise<BotTurn> {
    const { store, model, ids, clock } = this.#deps;
    const {
      attachments,
      modelProfile,
      modelRevision,
      fallback,
      contextDigest,
      disableExtensions,
      uiLocale,
      ...record
    } = input;
    if (fallback && input.initiatedBy) throw new Error("BOT_ROUTE_CONFLICT");
    const prepared = this.prepare(input);
    const { bot, question, search } = prepared;
    const projectIds = prepared.projects.map((p) => p.id);
    const attachmentDigest = attachments
      ? this.#deps.hash.sha256Hex(JSON.stringify(attachments))
      : undefined;
    // Bind the caller's normalized intent, not the generated thread ID, live
    // history or routed answer. Replaying a committed turn never calls the model.
    const requestDigest = this.#deps.hash.sha256Hex(
      JSON.stringify({
        workspaceId: bot.workspaceId,
        botId: bot.id,
        threadId: input.threadId,
        initiatedBy: input.initiatedBy,
        question: input.question.trim(),
        uiLocale,
        search: input.search?.trim() || undefined,
        smartSearch: !!input.smartSearch,
        projectIds,
        attachmentDigest,
        autoRoute: !!input.autoRoute,
        modelProfile: modelProfile ?? bot.modelProfile,
        modelRevision,
        fallback,
        contextDigest,
      }),
    );
    const previous = store.findRequest(bot, input.requestId);
    if (previous) {
      if (previous.digest !== requestDigest) throw new Error("BOT_REQUEST_CONFLICT");
      return previous.turn;
    }
    const threadId = input.threadId ?? ids.next("thread");
    const lock = JSON.stringify([bot.id, input.threadId ?? input.requestId]);
    const request = JSON.stringify([bot.id, "request", input.requestId]);
    if (this.#busy.has(lock) || this.#busy.has(request)) throw new Error("BOT_BUSY");
    this.#busy.add(lock);
    this.#busy.add(request);
    try {
      signal?.throwIfAborted();
      const reply = await model.answer({
        ...prepared,
        targetThreadId: threadId,
        disableExtensions,
        requestId: input.requestId,
        initiatedBy: input.initiatedBy,
        contextDigest,
        onText,
        signal,
      });
      signal?.throwIfAborted();
      const current = this.resolve(input);
      for (const id of projectIds) this.#folder(current, id);
      const turn: BotTurn = {
        ...record,
        ...(attachmentDigest ? { attachmentDigest } : {}),
        ...(reply.answeredBy ? { answeredBy: reply.answeredBy } : {}),
        projectIds,
        question,
        search,
        threadId,
        id: ids.next("turn"),
        answer: redactSecrets(reply.answer),
        references: reply.references,
        createdAt: clock.nowIso(),
        runId: null,
      };
      store.append(turn, requestDigest);
      return turn;
    } catch (error) {
      if (signal?.aborted) throw new Error("BOT_CHAT_STOPPED");
      throw error;
    } finally {
      this.#busy.delete(lock);
      this.#busy.delete(request);
    }
  }

  // One explicit handoff per turn. Stable receipts also cover a restart between create and start.
  async execute(
    input: Scope & {
      projectId: string;
      turnId: string;
      environment?: Bot["environment"];
      modelProfile?: string;
      prompt: string;
      confirm: true;
      remoteDeviceId?: string;
    },
  ) {
    if (input.confirm !== true) throw new Error("CONFIRMATION_REQUIRED");
    const bot = this.resolve(input);
    const { store, storage, engine, clock, ids, runnerAvailable } = this.#deps;
    const turn = store.find(bot, "id", input.turnId);
    if (!turn) throw new Error("TURN_NOT_FOUND");
    if (store.archived(bot, turn.threadId)) throw new Error("THREAD_ARCHIVED");
    const prompt = redactSecrets(input.prompt);
    const project = this.#folder(bot, input.projectId);
    if (project.access !== "write") throw new Error("BOT_FOLDER_READ_ONLY");
    if (turn.runId) {
      const run = storage.runs.get(turn.runId);
      if (
        !run ||
        run.workspaceId !== bot.workspaceId ||
        run.projectId !== project.id ||
        storage.tasks.get(run.taskId)?.prompt !== prompt
      )
        throw new Error("BOT_REQUEST_CONFLICT");
      return { runId: turn.runId };
    }
    if (bot.environment === "remote" && !input.environment)
      throw new Error("BOT_REMOTE_CONFIRMATION_REQUIRED");
    if (
      (input.environment && input.environment !== bot.environment) ||
      (input.modelProfile && input.modelProfile !== bot.modelProfile)
    )
      throw new Error("BOT_REQUEST_CONFLICT");
    if (!this.#deps.folders.valid(project)) throw new Error("BOT_FOLDER_INVALID");
    if (!runnerAvailable()) throw new Error("HOST_OFFLINE");
    const runId = engine.commitCommands((execute) => {
      const invoke = (body: CommandBody) => {
        const result = execute({
          v: 1,
          commandId: `bot_${turn.id}_${body.type}`,
          nonce: ids.next("nonce"),
          deviceId: input.remoteDeviceId ?? bot.id,
          clientKind: input.remoteDeviceId ? "remote" : "local",
          workspaceId: bot.workspaceId,
          issuedAt: clock.nowIso(),
          expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
          body,
        });
        if (!result.ok) throw new Error(result.code);
        return result.data;
      };
      const taskId = String(
        invoke({
          type: "task.create",
          projectId: project.id,
          prompt,
          modelProfile: bot.modelProfile,
          modelSelectionMode: "pinned",
        }).taskId,
      );
      const task = storage.tasks.get(taskId);
      if (
        !task ||
        task.workspaceId !== bot.workspaceId ||
        task.projectId !== project.id ||
        task.prompt !== prompt ||
        task.modelProfile !== bot.modelProfile
      )
        throw new Error("BOT_REQUEST_CONFLICT");
      const runId = String(invoke({ type: "run.start", taskId }).runId);
      if (storage.runs.get(runId)?.taskId !== taskId) throw new Error("BOT_REQUEST_CONFLICT");
      store.attachRun(turn, runId);
      return runId;
    });
    await engine.flushOutbox();
    return { runId };
  }

  async recover(bot: Bot, input: { parentId: string; threadId: string; checkpointId?: string }) {
    const { store, storage, engine, clock, ids, runnerAvailable } = this.#deps;
    const parent = storage.runs.get(input.parentId);
    const turn = store.find(bot, "run_id", input.parentId);
    if (
      !parent ||
      !turn ||
      turn.threadId !== input.threadId ||
      parent.workspaceId !== bot.workspaceId ||
      parent.retryBlocked ||
      parent.environment !== bot.environment ||
      !runnerAvailable() ||
      store.archived(bot, turn.threadId) ||
      store.hasActiveRun(bot.workspaceId, parent.projectId)
    )
      throw new Error("BOT_REQUEST_CONFLICT");
    const runId = engine.commitCommands((execute) => {
      const now = clock.nowIso();
      const result = execute({
        v: 1,
        commandId: "recover_" + parent.id,
        deviceId: bot.id,
        clientKind: "local",
        nonce: ids.next("nonce"),
        workspaceId: bot.workspaceId,
        issuedAt: now,
        expiresAt: new Date(clock.nowMs() + 60000).toISOString(),
        body: input.checkpointId
          ? { type: "run.fork", parentRunId: parent.id, checkpointId: input.checkpointId }
          : { type: "run.start", taskId: parent.taskId },
      });
      if (!result.ok) throw new Error(result.code);
      const runId = String(result.data.runId);
      const next = storage.runs.get(runId);
      if (
        !next ||
        next.workspaceId !== bot.workspaceId ||
        next.taskId !== parent.taskId ||
        next.projectId !== parent.projectId
      )
        throw new Error("BOT_REQUEST_CONFLICT");
      if (!result.replayed)
        store.append({
          workspaceId: bot.workspaceId,
          botId: bot.id,
          id: ids.next("turn"),
          requestId: ids.next("request"),
          threadId: turn.threadId,
          projectIds: [parent.projectId],
          question: "Recover task " + parent.id,
          answer: input.checkpointId
            ? "Forked checkpoint " + input.checkpointId
            : "Started a new attempt",
          createdAt: now,
          references: [],
          runId,
        });
      return runId;
    });
    await engine.flushOutbox();
    return { runId };
  }
}
