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
    this.#db
      .prepare(`INSERT INTO bots(id,workspace_id,name,avatar,instructions,model_profile,skills_json,environment,memory,created_at)
      VALUES (:botId,:workspaceId,:name,:avatar,:instructions,:modelProfile,:skills,:environment,:memory,:createdAt)`)
      .run({
        botId: b.id,
        workspaceId: b.workspaceId,
        name: b.name,
        avatar: b.avatar,
        instructions: b.instructions,
        modelProfile: b.modelProfile,
        skills: JSON.stringify(b.skills),
        environment: b.environment,
        memory: b.memory,
        createdAt: b.createdAt,
      });
    if (b.disabled) new BotLibraryStore(this.#db).setDisabled(b, true);
  }
  update(b: Bot) {
    this.#db
      .prepare(
        `UPDATE bots SET name=:name,avatar=:avatar,instructions=:instructions,model_profile=:modelProfile,skills_json=:skills,environment=:environment,memory=:memory WHERE workspace_id=:workspaceId AND id=:botId`,
      )
      .run({
        name: b.name,
        avatar: b.avatar,
        instructions: b.instructions,
        modelProfile: b.modelProfile,
        skills: JSON.stringify(b.skills),
        environment: b.environment,
        memory: b.memory,
        workspaceId: b.workspaceId,
        botId: b.id,
      });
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
      .prepare(
        "INSERT INTO bot_folders(workspace_id,bot_id,project_id,access) VALUES(:workspaceId,:botId,:projectId,:access)",
      )
      .run({ workspaceId: bot.workspaceId, botId: bot.id, projectId, access });
  }
  access(bot: Bot, projectId: string, access: BotFolder["access"]) {
    // A later re-grant must not implicitly revive an old execution authorization.
    if (access === "read")
      new BotAutomationStore(this.#db).pauseFolder(bot.workspaceId, bot.id, projectId);
    this.#db
      .prepare(
        "UPDATE bot_folders SET access=:access WHERE workspace_id=:workspaceId AND bot_id=:botId AND project_id=:projectId",
      )
      .run({ access, workspaceId: bot.workspaceId, botId: bot.id, projectId });
  }
  unbind(bot: Bot, projectId: string) {
    this.#db
      .prepare(
        "DELETE FROM bot_folders WHERE workspace_id=:workspaceId AND bot_id=:botId AND project_id=:projectId",
      )
      .run({ workspaceId: bot.workspaceId, botId: bot.id, projectId });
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
      WHERE workspace_id=:workspaceId AND bot_id=:botId AND request_id=:requestId`)
      .get({ workspaceId: bot.workspaceId, botId: bot.id, requestId });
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
    VALUES(:turnId,:workspaceId,:botId,:threadId,:requestId,:question,:search,:smartSearch,:answer,:projectIds,:references,:createdAt,:runId,:initiatedBy,:attachmentDigest,:answeredBy,:autoRoute,:requestDigest)`)
      .run({
        turnId: t.id,
        workspaceId: t.workspaceId,
        botId: t.botId,
        threadId: t.threadId,
        requestId: t.requestId,
        question: t.question,
        search: t.search ?? null,
        smartSearch: Number(t.smartSearch ?? false),
        answer: t.answer,
        projectIds: JSON.stringify(t.projectIds ?? []),
        references: JSON.stringify(t.references),
        createdAt: t.createdAt,
        runId: t.runId,
        initiatedBy: t.initiatedBy ?? null,
        attachmentDigest: t.attachmentDigest ?? null,
        answeredBy: t.answeredBy ?? null,
        autoRoute: Number(t.autoRoute ?? false),
        requestDigest: requestDigest ?? null,
      });
  }
  find(bot: Bot, field: "id" | "request_id" | "run_id", value: string) {
    const row = this.#db
      .prepare(
        `SELECT ${turnFields} FROM bot_turns WHERE workspace_id=:workspaceId AND bot_id=:botId AND ${field}=:value`,
      )
      .get({ workspaceId: bot.workspaceId, botId: bot.id, value });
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
      .prepare(`SELECT ${turnFields} FROM bot_turns WHERE workspace_id=:workspaceId AND bot_id=:botId AND thread_id=:threadId
      AND (:before IS NULL OR seq < (SELECT seq FROM bot_turns WHERE id=:before AND bot_id=:botId AND thread_id=:threadId))
      ORDER BY seq DESC LIMIT 12`)
      .all({ workspaceId: bot.workspaceId, botId: bot.id, threadId, before: before ?? null })
      .map(turn)
      .reverse();
  }
  attachRun(t: BotTurn, runId: string) {
    this.#db
      .prepare(
        "UPDATE bot_turns SET run_id=:runId WHERE id=:turnId AND bot_id=:botId AND run_id IS NULL",
      )
      .run({ runId, turnId: t.id, botId: t.botId });
  }
}
