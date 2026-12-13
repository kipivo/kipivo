import type { DatabaseSync } from "node:sqlite";
import type {
  Workflow,
  ProbeState,
  AssistantEvent,
  AssistantPolicy,
  Insight,
  Bot,
  ExecutorSpec,
} from "@kipivo/protocol/domain";

export const ASSISTANT_SQL = `
CREATE TABLE IF NOT EXISTS bot_assistant (
 workspace_id TEXT NOT NULL, bot_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 PRIMARY KEY(workspace_id,bot_id,kind,id),
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS assistant_scope ON bot_assistant(kind,bot_id);
`;
type Records = {
  workflow: Workflow;
  policy: AssistantPolicy;
  event: AssistantEvent;
  goal: { threadId: string };
  insight: Insight;
  calls: { count: number };
  notice: { at: number; batch?: string };
  session: { session: string; revision: string };
  external: { selected: true };
  probe: { runId: string; projectId: string };
  executor: {
    probe?: boolean;
    result?: ProbeState;
    spec: ExecutorSpec;
    revision: string;
    session?: string;
    binding: string;
    projectId: string;
    environment: string;
  };
  compact: { seq: number; ids: string[] };
  cursor: { seq: number };
};
export class AssistantStore {
  constructor(private db: DatabaseSync) {}
  get<K extends keyof Records>(bot: Bot, kind: K, id: string): Records[K] | undefined {
    const row = this.db
      .prepare(
        "SELECT body FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind=? AND id=?",
      )
      .get(bot.workspaceId, bot.id, kind, id);
    return row && JSON.parse(String(row.body));
  }
  list<K extends keyof Records>(bot: Bot, kind: K, limit = 200): Records[K][] {
    return this.db
      .prepare(
        "SELECT body FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind=? ORDER BY rowid DESC LIMIT ?",
      )
      .all(bot.workspaceId, bot.id, kind, limit)
      .map((row) => JSON.parse(String(row.body)));
  }
  put<K extends keyof Records>(bot: Bot, kind: K, id: string, body: Records[K]) {
    this.db
      .prepare(
        "INSERT INTO bot_assistant VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,bot_id,kind,id) DO UPDATE SET body=excluded.body",
      )
      .run(bot.workspaceId, bot.id, kind, id, JSON.stringify(body));
  }
  remove(bot: Bot, kind: keyof Records, id: string) {
    return !!this.db
      .prepare("DELETE FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind=? AND id=?")
      .run(bot.workspaceId, bot.id, kind, id).changes;
  }
  // Saving a rule gives it a new insertion position. Compare with event insertion
  // order, including when two requests arrive within the same millisecond.
  workflowsBefore(bot: Bot, eventId: string): Workflow[] {
    return this.db
      .prepare(`SELECT f.body FROM bot_assistant f JOIN bot_assistant e
      ON f.workspace_id=e.workspace_id AND f.bot_id=e.bot_id
      WHERE e.workspace_id=? AND e.bot_id=? AND e.kind='event' AND e.id=?
      AND f.kind='workflow' AND f.rowid<e.rowid`)
      .all(bot.workspaceId, bot.id, eventId)
      .map((r) => JSON.parse(String(r.body)));
  }
  progress(bot: Bot, now: string) {
    const row = this.db
      .prepare(`WITH scoped AS (
      SELECT r.status, r.last_check_json, row_number() OVER (PARTITION BY task_id ORDER BY created_at DESC, r.rowid DESC) AS attempt
      FROM runs r JOIN bot_folders f ON r.project_id=f.project_id AND r.workspace_id=f.workspace_id
      WHERE f.workspace_id=? AND f.bot_id=?
    ) SELECT count(*) FILTER (WHERE status IN ('queued','dispatching','running','cancelling')) AS active,
      count(*) FILTER (WHERE status='awaiting_approval') AS approvals,
      count(*) FILTER (WHERE attempt=1 AND (status IN ('failed','interrupted') OR json_extract(last_check_json,'$.status')='failed')) AS failed,
      (SELECT count(*) FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind='event'
        AND json_extract(body,'$.read')=0 AND coalesce(json_extract(body,'$.remindAt'),'')<=?) AS unread FROM scoped`)
      .get(bot.workspaceId, bot.id, bot.workspaceId, bot.id, now)!;
    return {
      active: Number(row.active),
      approvals: Number(row.approvals),
      failed: Number(row.failed),
      unread: Number(row.unread),
    };
  }
  unbind(workspace: string, bot: string, project: string) {
    this.db
      .prepare(`UPDATE bot_assistant SET body=json_set(body,'$.enabled',json('false'),'$.version',json_extract(body,'$.version')+1)
    WHERE kind='workflow' AND ((workspace_id=? AND bot_id=? AND json_extract(body,'$.projectId')=?) OR EXISTS(SELECT 1 FROM json_each(body,'$.steps') s WHERE json_extract(s.value,'$.botId')=? AND json_extract(s.value,'$.projectId')=?))`)
      .run(workspace, bot, project, bot, project);

    this.db
      .prepare(
        "DELETE FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind!='workflow' AND (json_extract(body,'$.projectId')=? OR kind IN ('session','compact'))",
      )
      .run(workspace, bot, project);
  }
  prune(bot: Bot, now: number) {
    this.db
      .prepare(
        "DELETE FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND ((kind='notice' AND json_extract(body,'$.at')<?) OR (kind='event' AND json_extract(body,'$.at')<?) OR (kind='calls' AND id<?))",
      )
      .run(
        bot.workspaceId,
        bot.id,
        now - 3600000,
        new Date(now - 30 * 86400000).toISOString(),
        new Date(now - 32 * 86400000).toISOString().slice(0, 10),
      );
  }
  recentNotices(bot: Bot, now: number) {
    return Number(
      this.db
        .prepare(
          "SELECT count(DISTINCT json_extract(body,'$.batch')) n FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind='notice' AND json_extract(body,'$.at')>?",
        )
        .get(bot.workspaceId, bot.id, now - 3600000)?.n,
    );
  }
  discardCandidate(bot: Bot, turnId: string) {
    this.db
      .prepare(`DELETE FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind='insight'
      AND json_extract(body,'$.source')='turn' AND json_extract(body,'$.sourceId')=?
      AND json_extract(body,'$.state') IN ('proposed','conflict')`)
      .run(bot.workspaceId, bot.id, turnId);
  }
  inbox(bot: Bot) {
    // Keep older unread items reachable after a bulk action on the first page.
    return this.db
      .prepare(`SELECT body FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind='event'
      ORDER BY json_extract(body,'$.read'),
        (json_extract(body,'$.read')=0 AND json_extract(body,'$.kind')='approval') DESC,
        rowid DESC LIMIT 200`)
      .all(bot.workspaceId, bot.id)
      .map((row) => JSON.parse(String(row.body)) as AssistantEvent);
  }
  pending(bot: Bot) {
    return this.db
      .prepare(`SELECT body FROM bot_assistant
    WHERE workspace_id=? AND bot_id=? AND kind='event' AND json_extract(body,'$.read')=0
    ORDER BY CASE json_extract(body,'$.kind') WHEN 'approval' THEN 0 WHEN 'failure' THEN 1 WHEN 'check' THEN 1 ELSE 2 END,
    json_extract(body,'$.via')='pending' DESC,rowid ASC`)
      .all(bot.workspaceId, bot.id)
      .map((row) => JSON.parse(String(row.body)) as AssistantEvent);
  }
  counts(bot: Bot, from: string, until: string) {
    const row = this.db
      .prepare(`SELECT
    (SELECT count(*) FROM goal_progress WHERE workspace_id=? AND recorded_at>=? AND recorded_at<?) AS progress,
    (SELECT count(*) FROM bot_assistant WHERE workspace_id=? AND bot_id=? AND kind='event' AND json_extract(body,'$.at')>=? AND json_extract(body,'$.at')<?) AS decisions`)
      .get(bot.workspaceId, from, until, bot.workspaceId, bot.id, from, until);
    return { progress: Number(row?.progress), decisions: Number(row?.decisions) };
  }
  turns(bot: Bot, after: number, limit = 30) {
    return this.db
      .prepare(`SELECT seq,id,thread_id AS threadId,project_ids_json AS projects,substr(question,1,500) AS question
 FROM bot_turns t WHERE workspace_id=? AND bot_id=? AND seq>? AND NOT EXISTS (SELECT 1 FROM bot_memory_decisions d WHERE d.turn_id=t.id) AND initiated_by IS NULL AND attachment_digest IS NULL AND search IS NULL AND smart_search=0 ORDER BY seq LIMIT ?`)
      .all(bot.workspaceId, bot.id, after, limit) as unknown as {
      seq: number;
      id: string;
      threadId: string;
      projects: string;
      question: string;
    }[];
  }
  latestSequence(bot: Bot) {
    return Number(
      this.db
        .prepare("SELECT max(seq) n FROM bot_turns WHERE workspace_id=? AND bot_id=?")
        .get(bot.workspaceId, bot.id)?.n ?? 0,
    );
  }
  // Persist source IDs only. Fresh joins recheck the scope when a turn later gains a Run.
  compact(
    bot: Bot,
    { thread, projects, skip }: { thread: string; projects: string[]; skip: string[] },
  ) {
    const key = JSON.stringify([thread, [...projects].sort()]);
    const previous = this.get(bot, "compact", key) ?? { seq: 0, ids: [] };
    const query = this.db
      .prepare(`SELECT t.seq,t.id,substr(t.question,1,160) question,substr(t.answer,1,240) answer
 FROM bot_turns t LEFT JOIN runs r ON r.id=t.run_id AND t.workspace_id=r.workspace_id
 WHERE t.workspace_id=? AND t.bot_id=? AND t.thread_id=?
 AND (t.seq>? OR t.id IN (SELECT value FROM json_each(?)))
 AND NOT EXISTS (SELECT 1 FROM json_each(t.project_ids_json) WHERE value NOT IN (SELECT value FROM json_each(?)))
 AND (t.run_id IS NULL OR r.project_id IN (SELECT value FROM json_each(?)))
 ORDER BY t.seq`);
    const scope = JSON.stringify(projects);
    const rows = query.all(
      bot.workspaceId,
      bot.id,
      thread,
      previous.seq,
      JSON.stringify(previous.ids),
      scope,
      scope,
    ) as unknown as { id: string; seq: number; question: string; answer: string }[];
    const milestones = rows.filter((t) =>
      /决定|决定了|约定|下一步|必须|结论|decid|agreed|next step|must|conclusion/iu.test(
        t.question + " " + t.answer,
      ),
    );
    const keep = new Set([...rows.slice(0, 2), ...milestones.slice(-14), ...rows.slice(-8)]);
    const selected = rows.filter((t) => keep.has(t));
    if ((rows.at(-1)?.seq ?? 0) > previous.seq)
      this.put(bot, "compact", key, { seq: rows.at(-1)!.seq, ids: selected.map((t) => t.id) });
    return selected
      .filter((t) => !skip.includes(t.id))
      .map(({ id, question, answer }) => ({ turnId: id, question, answer }));
  }
}
