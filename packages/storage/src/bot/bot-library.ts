import type { DatabaseSync } from "node:sqlite";
import type {
  BotQuickAccess,
  Bot,
  BotMemory,
  BotLessonRun,
  BotThread,
  BotThreadEdit,
} from "@kipivo/protocol/domain";

export const BOT_LIBRARY_SQL = `
CREATE TABLE IF NOT EXISTS bot_disabled (
  workspace_id TEXT NOT NULL, bot_id TEXT PRIMARY KEY,
  FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bot_thread_settings (
  workspace_id TEXT NOT NULL, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  title TEXT, pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(bot_id,thread_id),
  FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS bot_memories (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, bot_id TEXT NOT NULL,
  project_id TEXT, text TEXT NOT NULL, memory_key TEXT, version INTEGER NOT NULL CHECK(version>0),
  source_turn_id TEXT REFERENCES bot_turns(id) ON DELETE CASCADE,
  source_run_id TEXT UNIQUE REFERENCES runs(id) ON DELETE CASCADE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE,
  CHECK(source_run_id IS NULL OR (source_turn_id IS NULL AND project_id IS NOT NULL)),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS bot_memory_text ON bot_memories(bot_id,coalesce(project_id,''),text);
CREATE UNIQUE INDEX IF NOT EXISTS bot_memory_key ON bot_memories(bot_id,coalesce(project_id,''),memory_key) WHERE memory_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS bot_memory_scope ON bot_memories(bot_id,project_id,updated_at);
CREATE TABLE IF NOT EXISTS bot_memory_decisions (
  turn_id TEXT PRIMARY KEY REFERENCES bot_turns(id) ON DELETE CASCADE,
  accepted INTEGER NOT NULL
);
`;

type Owner = Pick<Bot, "id" | "workspaceId">;
const memoryColumns =
  "id,workspace_id AS workspaceId,bot_id AS botId,project_id AS projectId,text,memory_key AS key,version,source_turn_id AS sourceTurnId,source_run_id AS sourceRunId,created_at AS createdAt,updated_at AS updatedAt";

function terms(value: string) {
  const words =
    value
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_])+/gu) ?? [];
  const result = new Set<string>();
  for (const word of words) {
    if (/^\p{Script=Han}/u.test(word)) {
      // Chinese questions usually do not separate words with whitespace.
      const chars = [...word];
      for (let i = 1; i < chars.length; i++) result.add(chars[i - 1] + chars[i]!);
    } else if (word.length > 1) result.add(word);
  }
  return result;
}

function score(memory: BotMemory, query: Set<string>) {
  if (!query.size) return 0;
  let points = 0;
  for (const term of terms(memory.key ?? "")) if (query.has(term)) points += 3;
  for (const term of terms(memory.text)) if (query.has(term)) points += 1;
  return points;
}

export class BotLibraryStore {
  constructor(private readonly db: DatabaseSync) {}

  quickAccess(now: string): BotQuickAccess {
    const chats = this.db
      .prepare(`SELECT b.workspace_id AS workspaceId,b.id AS botId,b.name AS botName,
        b.model_profile AS modelProfile, json_group_array(p.name) FILTER (WHERE p.id IS NOT NULL) AS names
      FROM bots b LEFT JOIN bot_folders f ON f.bot_id=b.id AND f.workspace_id=b.workspace_id
      LEFT JOIN projects p ON p.id=f.project_id AND p.workspace_id=b.workspace_id
      WHERE NOT EXISTS(SELECT 1 FROM bot_disabled WHERE bot_id=b.id)
      GROUP BY b.id ORDER BY b.rowid DESC`)
      .all()
      .map(({ names, ...row }) => ({
        ...row,
        folders: JSON.parse(String(names)),
      })) as BotQuickAccess["chats"];
    const runs = this.db
      .prepare(`SELECT b.workspace_id AS workspaceId,b.id AS botId,b.name AS botName,
        r.id AS runId,p.id AS projectId,p.name AS projectName,
        CASE WHEN r.status='succeeded' THEN 'checking' ELSE r.status END AS status,
        MIN(a.expires_at) AS expiresAt
      FROM runs r JOIN bots b ON b.workspace_id=r.workspace_id
      JOIN bot_folders f ON f.bot_id=b.id AND f.workspace_id=r.workspace_id AND f.project_id=r.project_id
      JOIN projects p ON p.workspace_id=r.workspace_id AND p.id=r.project_id
      LEFT JOIN approvals a ON a.run_id=r.id AND a.workspace_id=r.workspace_id AND a.status='pending' AND a.expires_at>?
      WHERE NOT EXISTS(SELECT 1 FROM bot_disabled WHERE bot_id=b.id)
      AND (r.status IN ('queued','dispatching','running','awaiting_approval','cancelling','unknown')
        OR (r.status='succeeded' AND json_extract(r.last_check_json,'$.status')='running'))
      GROUP BY r.id ORDER BY expiresAt IS NULL,expiresAt,r.updated_at DESC,r.id`)
      .all(now) as BotQuickAccess["runs"];
    return { chats, runs };
  }

  setDisabled(bot: Owner, disabled: boolean) {
    this.db
      .prepare(
        disabled
          ? "INSERT OR IGNORE INTO bot_disabled(workspace_id,bot_id) VALUES(:workspaceId,:botId)"
          : "DELETE FROM bot_disabled WHERE workspace_id=:workspaceId AND bot_id=:botId",
      )
      .run({ workspaceId: bot.workspaceId, botId: bot.id });
  }

  remove(bot: Owner) {
    // Call within a transaction. Only a Bot-owned workspace is deletable. Never follow project paths.
    const ws = bot.workspaceId;
    const result = this.db
      .prepare(
        "DELETE FROM workspaces WHERE id=:ws AND EXISTS(SELECT 1 FROM bots WHERE workspace_id=:ws AND id=:botId)",
      )
      .run({ ws, botId: bot.id });
    if (!result.changes) return false;
    for (const table of [
      "command_receipts",
      "workspace_seq_counters",
      "workspace_events",
      "search_fts",
    ]) {
      this.db.prepare(`DELETE FROM ${table} WHERE workspace_id=?`).run(ws);
    }
    this.db
      .prepare("DELETE FROM outbox WHERE json_extract(payload_json,'$.workspaceId')=?")
      .run(ws);
    return true;
  }

  archived(bot: Owner, threadId: string) {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM bot_thread_settings WHERE workspace_id=:workspaceId AND bot_id=:botId AND thread_id=:threadId AND archived=1",
        )
        .get({ workspaceId: bot.workspaceId, botId: bot.id, threadId }),
    );
  }
  threads(
    bot: Owner,
    {
      query = "",
      archived = false,
      threadId,
    }: { query?: string; archived?: boolean; threadId?: string } = {},
  ): BotThread[] {
    const rows = this.db
      .prepare(`WITH grouped AS (
      SELECT thread_id, min(seq) AS first_seq,max(seq) AS last_seq,
      max(CASE WHEN :query='' OR instr(lower(question),lower(:query)) OR instr(lower(answer),lower(:query)) THEN 1 ELSE 0 END) AS matches
      FROM bot_turns WHERE workspace_id=:workspaceId AND bot_id=:botId AND (:threadId IS NULL OR thread_id=:threadId) GROUP BY thread_id
    ) SELECT b.workspace_id AS workspaceId,b.bot_id AS botId,b.thread_id AS threadId,
      coalesce(s.title,substr(b.question,1,60)) AS title,last.created_at AS updatedAt,
      coalesce(s.pinned,0) AS pinned,coalesce(s.archived,0) AS archived
      FROM grouped t JOIN bot_turns b ON b.seq=t.first_seq JOIN bot_turns last ON last.seq=t.last_seq
      LEFT JOIN bot_thread_settings s ON s.bot_id=b.bot_id AND s.thread_id=b.thread_id
      WHERE (:threadId IS NOT NULL OR coalesce(s.archived,0)=:archived) AND (matches OR instr(lower(s.title),lower(:query)))
      ORDER BY pinned DESC,last.seq DESC`)
      .all({
        query,
        workspaceId: bot.workspaceId,
        botId: bot.id,
        threadId: threadId ?? null,
        archived: Number(archived),
      });
    return rows.map(
      (row) => ({ ...row, pinned: !!row.pinned, archived: !!row.archived }) as BotThread,
    );
  }
  editThread(bot: Owner, input: BotThreadEdit) {
    const previous = this.threads(bot, { threadId: input.threadId })[0];
    if (!previous) return undefined;
    this.db
      .prepare(`INSERT INTO bot_thread_settings(workspace_id,bot_id,thread_id,title,pinned,archived)
      VALUES(:workspaceId,:botId,:threadId,:title,:pinned,:archived) ON CONFLICT(bot_id,thread_id) DO UPDATE SET title=excluded.title,pinned=excluded.pinned,archived=excluded.archived`)
      .run({
        workspaceId: bot.workspaceId,
        botId: bot.id,
        threadId: input.threadId,
        title: input.title ?? previous.title,
        pinned: Number(input.pinned ?? previous.pinned),
        archived: Number(input.archived ?? previous.archived),
      });
    return this.threads(bot, { threadId: input.threadId })[0];
  }
  // Only paired Bot handoffs in a live, unambiguous project scope are eligible.
  reviewRuns(bot: Owner, projectId?: string) {
    return this.db
      .prepare(`SELECT r.id AS runId,r.task_id AS taskId,r.project_id AS projectId,r.status,
      r.updated_at AS updatedAt,t.thread_id AS threadId,t.initiated_by AS initiatedBy,
      k.prompt,json_extract(r.last_check_json,'$.status') AS checkStatus,
      CASE WHEN r.status='failed' THEN substr(r.summary,1,100) END AS failure,
      (SELECT a.status FROM approvals a WHERE a.run_id=r.id AND a.workspace_id=r.workspace_id
        AND a.execution_id=r.execution_id AND a.status!='allowed'
        ORDER BY a.status='denied' DESC,a.status='expired' DESC LIMIT 1) AS approval
      FROM bot_turns t JOIN runs r ON r.id=t.run_id AND r.workspace_id=t.workspace_id
      JOIN tasks k ON k.id=r.task_id AND k.workspace_id=r.workspace_id AND k.project_id=r.project_id
      JOIN bot_folders f ON f.bot_id=t.bot_id AND f.workspace_id=t.workspace_id AND f.project_id=r.project_id
      WHERE t.workspace_id=:workspaceId AND t.bot_id=:botId AND (:projectId IS NULL OR r.project_id=:projectId)
        AND json_array_length(t.project_ids_json)=1 AND json_extract(t.project_ids_json,'$[0]')=r.project_id
        AND r.mode='agent' AND r.status IN ('succeeded','merged','failed','interrupted','cancelled')
        AND coalesce(json_extract(r.last_check_json,'$.status'),'')!='running'
        AND NOT EXISTS (SELECT 1 FROM bot_thread_settings s WHERE s.bot_id=t.bot_id AND s.thread_id=t.thread_id AND s.archived=1)
      ORDER BY r.updated_at DESC,t.seq DESC LIMIT 100`)
      .all({
        workspaceId: bot.workspaceId,
        botId: bot.id,
        projectId: projectId ?? null,
      }) as unknown as {
      runId: string;
      taskId: string;
      projectId: string;
      status: string;
      updatedAt: string;
      threadId: string;
      initiatedBy: string | null;
      prompt: string;
      checkStatus: string | null;
      failure: string | null;
      approval: string | null;
    }[];
  }

  // Keep summaries out of the picker. A direct preview must pass the same live scope checks.
  lessonRuns(bot: Owner, projectId?: string, runId?: string) {
    return this.db
      .prepare(`SELECT r.id AS runId,r.project_id AS projectId,r.status,r.updated_at AS updatedAt,
        coalesce(json_extract(r.last_check_json,'$.status'),'unknown') AS "check"
      FROM bot_turns t JOIN runs r ON r.id=t.run_id AND r.workspace_id=t.workspace_id
      JOIN bot_folders f ON f.bot_id=t.bot_id AND f.workspace_id=t.workspace_id AND f.project_id=r.project_id
      WHERE t.workspace_id=:workspaceId AND t.bot_id=:botId AND (:projectId IS NULL OR r.project_id=:projectId) AND (:runId IS NULL OR r.id=:runId)
        AND json_array_length(t.project_ids_json)=1 AND json_extract(t.project_ids_json,'$[0]')=r.project_id
        AND r.status IN ('succeeded','merged') AND r.mode='agent'
        AND (r.last_check_json IS NULL OR json_extract(r.last_check_json,'$.status') IN ('passed','unconfigured'))
        AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.run_id=r.id AND a.status!='allowed')
        AND NOT EXISTS (SELECT 1 FROM bot_thread_settings s WHERE s.bot_id=t.bot_id AND s.thread_id=t.thread_id AND s.archived=1)
        AND NOT EXISTS (SELECT 1 FROM bot_memories m WHERE m.source_run_id=r.id)
      ORDER BY r.updated_at DESC,r.id LIMIT 100`)
      .all({
        workspaceId: bot.workspaceId,
        botId: bot.id,
        projectId: projectId ?? null,
        runId: runId ?? null,
      }) as unknown as BotLessonRun[];
  }
  memories(bot: Owner) {
    return this.db
      .prepare(
        `SELECT ${memoryColumns} FROM bot_memories WHERE workspace_id=:workspaceId AND bot_id=:botId ORDER BY updated_at DESC,rowid DESC`,
      )
      .all({ workspaceId: bot.workspaceId, botId: bot.id }) as unknown as BotMemory[];
  }
  private selectContext(bot: Bot, projectIds: readonly string[], query: string) {
    if (bot.disabled || this.db.prepare("SELECT 1 FROM bot_disabled WHERE bot_id=?").get(bot.id))
      return [];
    // Intersect the calling snapshot with current grants. A stale caller must not revive a revoked scope.
    const requested = new Set(
      bot.folders
        .filter(
          (folder) => folder.workspaceId === bot.workspaceId && projectIds.includes(folder.id),
        )
        .map((folder) => folder.id),
    );
    const names = new Map(
      this.db
        .prepare(`SELECT f.project_id AS id,p.name FROM bot_folders f
      JOIN projects p ON p.workspace_id=f.workspace_id AND p.id=f.project_id
      WHERE f.workspace_id=:workspaceId AND f.bot_id=:botId`)
        .all({ workspaceId: bot.workspaceId, botId: bot.id })
        .filter((row) => requested.has(String(row.id)))
        .map((row) => [String(row.id), String(row.name)]),
    );
    const rows = this.db
      .prepare(`SELECT ${memoryColumns} FROM bot_memories WHERE workspace_id=:workspaceId AND bot_id=:botId
      AND (project_id IS NULL OR project_id IN (SELECT value FROM json_each(:projectIds)))
      ORDER BY updated_at DESC,rowid DESC`)
      .all({
        workspaceId: bot.workspaceId,
        botId: bot.id,
        projectIds: JSON.stringify([...names.keys()]),
      }) as unknown as BotMemory[];
    const localKeys = new Set(
      rows.filter((row) => row.projectId !== null && row.key).map((row) => row.key),
    );
    const keywords = terms(query.slice(0, 8000));
    const ranked = rows
      .filter((row) => row.projectId !== null || !row.key || !localKeys.has(row.key))
      .map((memory) => ({ memory, score: score(memory, keywords) }))
      .sort(
        (a, b) =>
          Number(b.memory.projectId !== null) - Number(a.memory.projectId !== null) ||
          b.score - a.score,
      );
    // Charge for escaped text, project labels and JSON punctuation, not only the note body.
    let remaining = 4096 - 2;
    const selected = [];
    for (const { memory } of ranked) {
      const { projectId, key, text } = memory;
      const value = {
        projectId,
        projectName: projectId === null ? null : names.get(projectId)!,
        key,
        text,
      };
      const size = JSON.stringify(value).length + (selected.length ? 1 : 0);
      if (size > remaining) continue;
      selected.push({ memory, value });
      remaining -= size;
      if (selected.length === 16) break;
    }
    return selected;
  }
  preview(bot: Bot, projectIds: readonly string[], query: string) {
    return this.selectContext(bot, projectIds, query).map((row) => row.memory);
  }
  context(bot: Bot, projectIds: readonly string[], query = "") {
    return this.selectContext(bot, projectIds, query).map((row) => row.value);
  }
  save(memory: BotMemory, edit: boolean) {
    const {
      id,
      workspaceId,
      botId,
      text,
      key,
      version,
      sourceTurnId,
      sourceRunId,
      projectId,
      createdAt,
      updatedAt,
    } = memory;
    const params = {
      projectId,
      text,
      key,
      version,
      sourceTurnId,
      sourceRunId,
      createdAt,
      updatedAt,
      workspaceId,
      botId,
      id,
    };
    const result = edit
      ? this.db
          .prepare(`UPDATE bot_memories SET project_id=:projectId,text=:text,memory_key=:key,version=:version,source_turn_id=:sourceTurnId,source_run_id=:sourceRunId,created_at=:createdAt,updated_at=:updatedAt
       WHERE workspace_id=:workspaceId AND bot_id=:botId AND id=:id AND version=:previousVersion`)
          .run({ ...params, previousVersion: version - 1 })
      : this.db
          .prepare(`INSERT INTO bot_memories(project_id,text,memory_key,version,source_turn_id,source_run_id,created_at,updated_at,workspace_id,bot_id,id)
        VALUES(:projectId,:text,:key,:version,:sourceTurnId,:sourceRunId,:createdAt,:updatedAt,:workspaceId,:botId,:id)`)
          .run(params);
    return result.changes === 1;
  }
  removeMemory(bot: Owner, id: string) {
    return (
      this.db
        .prepare(
          "DELETE FROM bot_memories WHERE workspace_id=:workspaceId AND bot_id=:botId AND id=:id",
        )
        .run({ workspaceId: bot.workspaceId, botId: bot.id, id }).changes === 1
    );
  }
  candidates(bot: Owner, turnId?: string) {
    return this.db
      .prepare(`SELECT id AS turnId,thread_id AS threadId,question,project_ids_json AS projects,created_at AS updatedAt FROM bot_turns t
      WHERE workspace_id=:workspaceId AND bot_id=:botId AND initiated_by IS NULL AND (:turnId IS NULL OR id=:turnId) AND NOT EXISTS (SELECT 1 FROM bot_memory_decisions d WHERE d.turn_id=t.id)
      ORDER BY seq DESC LIMIT 100`)
      .all({ workspaceId: bot.workspaceId, botId: bot.id, turnId: turnId ?? null }) as unknown as {
      turnId: string;
      threadId: string;
      question: string;
      projects: string;
      updatedAt: string;
    }[];
  }
  decisions(workspaceId: string) {
    return this.db
      .prepare(
        `SELECT turn_id AS turnId,accepted FROM bot_memory_decisions d JOIN bot_turns t ON t.id=d.turn_id WHERE t.workspace_id=? ORDER BY t.seq`,
      )
      .all(workspaceId)
      .map((row) => ({ turnId: String(row.turnId), accepted: !!row.accepted }));
  }
  decide(turnId: string, accept: boolean) {
    this.db
      .prepare("INSERT INTO bot_memory_decisions(turn_id,accepted) VALUES(:turnId,:accept)")
      .run({ turnId, accept: Number(accept) });
  }
}
