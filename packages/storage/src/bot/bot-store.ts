import { BotAutomationStore } from "./bot-automations.js";
import { BotLibraryStore } from "./bot-library.js";
import type { DatabaseSync } from "node:sqlite";
import type { Bot, BotFolder, BotThread, BotTurn } from "@kipivo/protocol/domain";

const botFields = `EXISTS(SELECT 1 FROM bot_disabled d WHERE d.bot_id=bots.id) AS disabled, id, workspace_id AS workspaceId, avatar, skills_json AS skillNames, environment, name, instructions,
model_profile AS modelProfile, memory, created_at AS createdAt`;
const turnFields = `id, workspace_id AS workspaceId, bot_id AS botId, thread_id AS threadId,
request_id AS requestId, attachment_digest AS attachmentDigest,answered_by AS answeredBy,auto_route AS autoRoute,initiated_by AS initiatedBy, question, search, smart_search AS smartSearch, answer, project_ids_json AS projects, references_json AS refs, created_at AS createdAt, run_id AS runId`;
function turn(row: Record<string, unknown>): BotTurn {
  const {
    attachmentDigest,
    answeredBy,
    autoRoute,
    refs,
    projects,
    search,
    smartSearch,
    initiatedBy,
    ...fields
  } = row;
  return {
    ...fields,
    ...(attachmentDigest ? { attachmentDigest } : {}),
    ...(answeredBy ? { answeredBy } : {}),
    ...(autoRoute ? { autoRoute: true } : {}),
    ...(initiatedBy ? { initiatedBy } : {}),
    ...(search ? { search } : {}),
    ...(smartSearch ? { smartSearch: true } : {}),
    projectIds: JSON.parse(String(projects)),
    references: JSON.parse(String(refs)),
  } as BotTurn;
}

export class BotStore {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }
  insert(b: Bot) {
    this.#db
      .prepare(`INSERT INTO bots(id,workspace_id,name,avatar,instructions,model_profile,skills_json,environment,memory,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(
        b.id,
        b.workspaceId,
        b.name,
        b.avatar,
        b.instructions,
        b.modelProfile,
        JSON.stringify(b.skills),
        b.environment,
        b.memory,
        b.createdAt,
      );
    if (b.disabled) new BotLibraryStore(this.#db).setDisabled(b, true);
  }
  update(b: Bot) {
    this.#db
      .prepare(
        `UPDATE bots SET name=?,avatar=?,instructions=?,model_profile=?,skills_json=?,environment=?,memory=? WHERE workspace_id=? AND id=?`,
      )
      .run(
        b.name,
        b.avatar,
        b.instructions,
        b.modelProfile,
        JSON.stringify(b.skills),
        b.environment,
        b.memory,
        b.workspaceId,
        b.id,
      );
  }
  hasActiveRun(workspaceId: string, projectId?: string) {
    return Boolean(
      this.#db
        .prepare(`SELECT 1 FROM runs WHERE workspace_id=? AND (? IS NULL OR project_id=?)
      AND (status IN ('queued','dispatching','running','awaiting_approval','cancelling','unknown')
        OR (status='succeeded' AND json_extract(last_check_json,'$.status')='running')) LIMIT 1`)
        .get(workspaceId, projectId ?? null, projectId ?? null),
    );
  }
  ownsWorkspace(workspaceId: string) {
    return Boolean(this.#db.prepare("SELECT 1 FROM bots WHERE workspace_id=?").get(workspaceId));
  }
  forWorkspace(workspaceId: string): Bot | undefined {
    return this.list(workspaceId)[0];
  }

  list(workspaceId?: string): Bot[] {
    const rows =
      workspaceId === undefined
        ? this.#db.prepare(`SELECT ${botFields} FROM bots ORDER BY rowid DESC`).all()
        : this.#db.prepare(`SELECT ${botFields} FROM bots WHERE workspace_id=?`).all(workspaceId);
    return rows.map(({ skillNames, disabled, ...row }) => {
      const folders = this.#db
        .prepare(`SELECT p.id,p.workspace_id AS workspaceId,p.name,p.kind,p.root_path AS rootPath,p.default_branch AS defaultBranch,
        p.created_at AS createdAt,p.updated_at AS updatedAt,p.version,f.access FROM bot_folders f
        JOIN projects p ON p.id=f.project_id AND p.workspace_id=f.workspace_id WHERE f.bot_id=? ORDER BY f.rowid`)
        .all(String(row.id))
        .map(({ defaultBranch, ...folder }) => ({
          ...folder,
          ...(defaultBranch ? { defaultBranch } : {}),
        }));
      return {
        ...row,
        ...(disabled ? { disabled: true } : {}),
        skills: JSON.parse(String(skillNames)),
        folders,
      } as Bot;
    });
  }
  get(workspaceId: string, id: string) {
    return this.list(workspaceId).find((b) => b.id === id);
  }
  bind(bot: Bot, projectId: string, access: BotFolder["access"]) {
    this.#db
      .prepare("INSERT INTO bot_folders(workspace_id,bot_id,project_id,access) VALUES(?,?,?,?)")
      .run(bot.workspaceId, bot.id, projectId, access);
  }
  access(bot: Bot, projectId: string, access: BotFolder["access"]) {
    // A later re-grant must not implicitly revive an old execution authorization.
    if (access === "read")
      new BotAutomationStore(this.#db).pauseFolder(bot.workspaceId, bot.id, projectId);
    this.#db
      .prepare("UPDATE bot_folders SET access=? WHERE workspace_id=? AND bot_id=? AND project_id=?")
      .run(access, bot.workspaceId, bot.id, projectId);
  }
  unbind(bot: Bot, projectId: string) {
    this.#db
      .prepare("DELETE FROM bot_folders WHERE workspace_id=? AND bot_id=? AND project_id=?")
      .run(bot.workspaceId, bot.id, projectId);
  }
  listTurns(workspaceId: string) {
    return this.#db
      .prepare(`SELECT ${turnFields} FROM bot_turns WHERE workspace_id=? ORDER BY seq`)
      .all(workspaceId)
      .map(turn);
  }
  // Imported history and task handoffs are not replayable chat requests.
  // Keep receipts private to this host, outside history and workspace exports.
  findRequest(bot: Bot, requestId: string) {
    const row = this.#db
      .prepare(`SELECT ${turnFields}, request_digest FROM bot_turns
      WHERE workspace_id=? AND bot_id=? AND request_id=?`)
      .get(bot.workspaceId, bot.id, requestId);
    if (!row) return;
    const { request_digest, ...fields } = row;
    return {
      turn: turn(fields),
      digest: typeof request_digest === "string" ? request_digest : null,
    };
  }
  append(t: BotTurn, requestDigest?: string) {
    this.#db
      .prepare(`INSERT INTO bot_turns(id,workspace_id,bot_id,thread_id,request_id,question,search,smart_search,answer,project_ids_json,references_json,created_at,run_id,initiated_by,attachment_digest,answered_by,auto_route,request_digest)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        t.id,
        t.workspaceId,
        t.botId,
        t.threadId,
        t.requestId,
        t.question,
        t.search ?? null,
        Number(t.smartSearch ?? false),
        t.answer,
        JSON.stringify(t.projectIds ?? []),
        JSON.stringify(t.references),
        t.createdAt,
        t.runId,
        t.initiatedBy ?? null,
        t.attachmentDigest ?? null,
        t.answeredBy ?? null,
        Number(t.autoRoute ?? false),
        requestDigest ?? null,
      );
  }
  find(bot: Bot, field: "id" | "request_id" | "run_id", value: string) {
    const row = this.#db
      .prepare(
        `SELECT ${turnFields} FROM bot_turns WHERE workspace_id=? AND bot_id=? AND ${field}=?`,
      )
      .get(bot.workspaceId, bot.id, value);
    return row ? turn(row) : undefined;
  }
  threads(bot: Bot): BotThread[] {
    return new BotLibraryStore(this.#db).threads(bot);
  }
  archived(bot: Bot, threadId: string) {
    return new BotLibraryStore(this.#db).archived(bot, threadId);
  }
  history(bot: Bot, threadId: string, before?: string) {
    return this.#db
      .prepare(`SELECT ${turnFields} FROM bot_turns WHERE workspace_id=? AND bot_id=? AND thread_id=?
      AND (? IS NULL OR seq < (SELECT seq FROM bot_turns WHERE id=? AND bot_id=? AND thread_id=?))
      ORDER BY seq DESC LIMIT 12`)
      .all(bot.workspaceId, bot.id, threadId, before ?? null, before ?? null, bot.id, threadId)
      .map(turn)
      .reverse();
  }
  attachRun(t: BotTurn, runId: string) {
    this.#db
      .prepare("UPDATE bot_turns SET run_id=? WHERE id=? AND bot_id=? AND run_id IS NULL")
      .run(runId, t.id, t.botId);
  }
}
