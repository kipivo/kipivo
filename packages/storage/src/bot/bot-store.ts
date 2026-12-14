import { enhanceSqlite } from "@voidmix/drizzle/sqlite/query";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { bots, folders, projects, turns } from "./bot-tables.js";
import { BotAutomationStore } from "./bot-automations.js";
import { BotLibraryStore } from "./bot-library.js";
import type { DatabaseSync } from "node:sqlite";
import type { Bot, BotFolder, BotThread, BotTurn } from "@kipivo/protocol/domain";

function settings(b: Bot) {
  const { name, avatar, instructions, modelProfile, skills, environment, memory } = b;
  return { name, avatar, instructions, modelProfile, skills, environment, memory };
}

// Keep local sequence numbers and request receipts out of history and workspace exports.
function turn(row: typeof turns.$inferSelect): BotTurn {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    botId: row.botId,
    threadId: row.threadId,
    requestId: row.requestId,
    question: row.question,
    answer: row.answer,
    projectIds: row.projectIds,
    references: row.references,
    createdAt: row.createdAt,
    runId: row.runId,
    ...(row.attachmentDigest ? { attachmentDigest: row.attachmentDigest } : {}),
    ...(row.answeredBy ? { answeredBy: row.answeredBy } : {}),
    ...(row.autoRoute ? { autoRoute: true } : {}),
    ...(row.initiatedBy ? { initiatedBy: row.initiatedBy } : {}),
    ...(row.search ? { search: row.search } : {}),
    ...(row.smartSearch ? { smartSearch: true } : {}),
  };
}

function turnScope(bot: Bot) {
  return and(eq(turns.workspaceId, bot.workspaceId), eq(turns.botId, bot.id));
}

function folderScope(bot: Bot) {
  return and(eq(folders.workspaceId, bot.workspaceId), eq(folders.botId, bot.id))!;
}

export class BotStore {
  readonly #db: DatabaseSync;
  readonly #bots;
  readonly #folders;
  readonly #turns;

  constructor(db: DatabaseSync, transaction: <T>(fn: () => T) => T) {
    this.#db = db;
    const client = enhanceSqlite({
      db: drizzle({ client: db, paramsInErrors: false }),
      transaction,
    });
    this.#bots = client.repo(bots, { idColumn: bots.id });
    this.#folders = client.repo(folders, { idColumn: folders.projectId });
    this.#turns = client.repo(turns, { idColumn: turns.id });
  }

  usesModelProfile(name: string) {
    return Boolean(
      this.#db
        .prepare(`SELECT 1 FROM bots WHERE model_profile = :name
        UNION ALL SELECT 1 FROM bot_automations
        WHERE status IN ('draft','enabled','paused')
          AND json_extract(body,'$.modelSource')='conversation'
          AND json_extract(body,'$.modelProfile')=:name
        LIMIT 1`)
        .get({ name }),
    );
  }

  insert(b: Bot) {
    this.#bots.insert({
      id: b.id,
      workspaceId: b.workspaceId,
      createdAt: b.createdAt,
      ...settings(b),
    });
    if (b.disabled) new BotLibraryStore(this.#db).setDisabled(b, true);
  }

  update(b: Bot) {
    this.#bots.scope(eq(bots.workspaceId, b.workspaceId)).updateById(b.id, settings(b));
  }

  hasActiveRun(workspaceId: string, projectId?: string) {
    return Boolean(
      this.#db
        .prepare(`SELECT 1 FROM runs WHERE workspace_id=:workspaceId AND (:projectId IS NULL OR project_id=:projectId)
      AND (status IN ('queued','dispatching','running','awaiting_approval','cancelling','unknown')
        OR (status='succeeded' AND json_extract(last_check_json,'$.status')='running')) LIMIT 1`)
        .get({ workspaceId, projectId: projectId ?? null }),
    );
  }
  ownsWorkspace(workspaceId: string) {
    return this.#bots.exists(eq(bots.workspaceId, workspaceId));
  }

  forWorkspace(workspaceId: string): Bot | undefined {
    return this.list(workspaceId)[0];
  }

  list(workspaceId?: string): Bot[] {
    const rows = this.#bots.db
      .select({
        bot: bots,
        disabled: sql<number>`EXISTS(SELECT 1 FROM bot_disabled d WHERE d.bot_id=${bots.id})`,
      })
      .from(bots)
      .where(workspaceId === undefined ? undefined : eq(bots.workspaceId, workspaceId))
      .orderBy(sql`bots.rowid DESC`)
      .all();
    if (!rows.length) return [];

    const byId = new Map<string, Bot>();
    for (const { bot, disabled } of rows) {
      byId.set(bot.id, { ...bot, ...(disabled ? { disabled: true } : {}), folders: [] });
    }
    const bindings = this.#folders.db
      .select({ botId: folders.botId, access: folders.access, project: projects })
      .from(folders)
      .innerJoin(
        projects,
        and(eq(projects.id, folders.projectId), eq(projects.workspaceId, folders.workspaceId)),
      )
      .where(workspaceId === undefined ? undefined : eq(folders.workspaceId, workspaceId))
      .orderBy(sql`bot_folders.rowid`)
      .all();
    for (const {
      botId,
      access,
      project: { defaultBranch, ...project },
    } of bindings) {
      byId
        .get(botId)
        ?.folders.push({ ...project, access, ...(defaultBranch ? { defaultBranch } : {}) });
    }
    return [...byId.values()];
  }

  get(workspaceId: string, id: string) {
    const bot = this.forWorkspace(workspaceId);
    return bot?.id === id ? bot : undefined;
  }

  bind(bot: Bot, projectId: string, access: BotFolder["access"]) {
    this.#folders.insert({ workspaceId: bot.workspaceId, botId: bot.id, projectId, access });
  }

  access(bot: Bot, projectId: string, access: BotFolder["access"]) {
    // A later re-grant must not implicitly revive an old execution authorization.
    if (access === "read")
      new BotAutomationStore(this.#db).pauseFolder(bot.workspaceId, bot.id, projectId);
    this.#folders.scope(folderScope(bot)).updateById(projectId, { access });
  }

  unbind(bot: Bot, projectId: string) {
    this.#folders.scope(folderScope(bot)).deleteById(projectId);
  }

  listTurns(workspaceId: string) {
    return this.#turns
      .findMany({ where: eq(turns.workspaceId, workspaceId), orderBy: turns.seq })
      .map(turn);
  }

  // Imported history and task handoffs are not replayable chat requests.
  findRequest(bot: Bot, requestId: string) {
    const row = this.#turns.findOne(and(turnScope(bot), eq(turns.requestId, requestId))!);
    if (row) return { turn: turn(row), digest: row.requestDigest };
  }

  append(t: BotTurn, requestDigest?: string) {
    // Avoid INSERT RETURNING and re-decoding the full answer and references.
    this.#turns.batchInsert([
      {
        ...t,
        seq: undefined,
        projectIds: t.projectIds ?? [],
        smartSearch: t.smartSearch ?? false,
        autoRoute: t.autoRoute ?? false,
        requestDigest: requestDigest ?? null,
      },
    ]);
  }

  find(bot: Bot, field: "id" | "request_id" | "run_id", value: string) {
    const column = { id: turns.id, request_id: turns.requestId, run_id: turns.runId }[field];
    const row = this.#turns.findOne(and(turnScope(bot), eq(column, value))!);
    return row ? turn(row) : undefined;
  }

  threads(bot: Bot): BotThread[] {
    return new BotLibraryStore(this.#db).threads(bot);
  }
  archived(bot: Bot, threadId: string) {
    return new BotLibraryStore(this.#db).archived(bot, threadId);
  }
  history(bot: Bot, threadId: string, before?: string) {
    const thread = and(turnScope(bot), eq(turns.threadId, threadId));
    const cursor =
      before === undefined
        ? undefined
        : this.#turns.db
            .select({ seq: turns.seq })
            .from(turns)
            .where(and(thread, eq(turns.id, before)));
    return this.#turns
      .findMany({
        where: and(thread, cursor && lt(turns.seq, cursor)),
        orderBy: desc(turns.seq),
        limit: 12,
      })
      .map(turn)
      .reverse();
  }

  attachRun(t: BotTurn, runId: string) {
    this.#turns.updateMany({
      where: and(
        eq(turns.id, t.id),
        eq(turns.workspaceId, t.workspaceId),
        eq(turns.botId, t.botId),
        isNull(turns.runId),
      )!,
      set: { runId },
      returning: false,
    });
  }
}
