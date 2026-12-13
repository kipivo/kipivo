import type { DatabaseSync } from "node:sqlite";
import type { Bot, BotUsagePolicy, BotUsageRow, BotGuide } from "@kipivo/protocol/domain";
export const BOT_STUDIO_SQL = `
CREATE TABLE IF NOT EXISTS bot_usage_policy (
 bot_id TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(json_valid(body)), identities TEXT NOT NULL CHECK(json_valid(identities))
);
CREATE TABLE IF NOT EXISTS bot_usage (
 bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,day TEXT NOT NULL,profile TEXT NOT NULL,model TEXT NOT NULL,
 project_id TEXT NOT NULL,kind TEXT NOT NULL,requests INTEGER NOT NULL,input INTEGER NOT NULL,output INTEGER NOT NULL,
 estimated INTEGER NOT NULL,unpriced INTEGER NOT NULL,usd REAL NOT NULL,
 PRIMARY KEY(bot_id,day,profile,model,project_id,kind)
);
CREATE TABLE IF NOT EXISTS bot_guides (
 id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
 project_id TEXT NOT NULL REFERENCES bot_folders(project_id) ON DELETE CASCADE,
 source_run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,enabled INTEGER NOT NULL,
 UNIQUE(bot_id,project_id,title)
);`;
export class BotStudioStore {
  constructor(private readonly db: DatabaseSync) {}
  policy(bot: Bot) {
    const row = this.db
      .prepare("SELECT body,identities FROM bot_usage_policy WHERE bot_id=?")
      .get(bot.id);
    const policy: BotUsagePolicy = row
      ? JSON.parse(String(row.body))
      : { revision: 0, dailyTokens: null, dailyUsd: null, lightProfile: null, rates: [] };
    const identities = new Set<string>(row ? JSON.parse(String(row.identities)) : []);
    return { policy, identities };
  }
  configure(bot: Bot, config: BotUsagePolicy, identities: string[]) {
    this.db
      .prepare(
        `INSERT INTO bot_usage_policy(bot_id,body,identities) VALUES(:botId,:config,:identities) ON CONFLICT(bot_id) DO UPDATE SET body=excluded.body,identities=excluded.identities`,
      )
      .run({
        botId: bot.id,
        config: JSON.stringify(config),
        identities: JSON.stringify(identities),
      });
  }
  record(bot: Bot, row: Omit<BotUsageRow, "requests">) {
    this.db
      .prepare(`INSERT INTO bot_usage(bot_id,day,profile,model,project_id,kind,requests,input,output,estimated,unpriced,usd)
   VALUES(:botId,:day,:profile,:model,:projectId,:kind,1,:input,:output,:estimated,:unpriced,:usd) ON CONFLICT DO UPDATE SET requests=requests+1,input=input+excluded.input,output=output+excluded.output,
   estimated=estimated+excluded.estimated,unpriced=unpriced+excluded.unpriced,usd=usd+excluded.usd`)
      .run({
        botId: bot.id,
        day: row.day,
        profile: row.profile,
        model: row.model,
        projectId: row.projectId ?? "",
        kind: row.kind,
        input: row.input,
        output: row.output,
        estimated: row.estimated,
        unpriced: row.unpriced,
        usd: row.usd,
      });
  }
  usage(bot: Bot, from: string) {
    return this.db
      .prepare(`SELECT day,profile,model,nullif(project_id,'') AS projectId,kind,requests,input,output,estimated,unpriced,usd
     FROM bot_usage WHERE bot_id=:botId AND day>=:from ORDER BY day DESC,requests DESC`)
      .all({ botId: bot.id, from }) as unknown as BotUsageRow[];
  }
  // Scope before truncation. Both the turn and its linked execution must belong to the selected folders.
  recall(bot: Bot, thread: string, projects: string[]) {
    return this.db
      .prepare(`SELECT t.id AS turnId,substr(t.question,1,512) AS question,substr(t.answer,1,1024) AS answer,t.run_id AS runId
   FROM bot_turns t LEFT JOIN runs r ON r.id=t.run_id AND r.workspace_id=t.workspace_id
   WHERE t.workspace_id=:workspaceId AND t.bot_id=:botId AND t.thread_id=:thread
   AND NOT EXISTS(SELECT 1 FROM json_each(t.project_ids_json) p WHERE p.value NOT IN (SELECT value FROM json_each(:projects)))
   AND (t.run_id IS NULL OR r.project_id IN (SELECT value FROM json_each(:projects)))
   ORDER BY t.seq DESC LIMIT 200`)
      .all({
        workspaceId: bot.workspaceId,
        botId: bot.id,
        thread,
        projects: JSON.stringify(projects),
      }) as unknown as { turnId: string; question: string; answer: string; runId: string | null }[];
  }
  guidance(bot: Bot, projectIds: string[]) {
    if (bot.disabled) return [];
    return this.guides(bot)
      .filter(
        (g) =>
          g.enabled &&
          projectIds.includes(g.projectId) &&
          bot.folders.some((f) => f.id === g.projectId),
      )
      .slice(0, 6)
      .map(({ projectId, title, body }) => ({ projectId, title, body }));
  }
  guides(bot: Pick<Bot, "id">): BotGuide[] {
    return this.db
      .prepare(
        `SELECT id,project_id AS projectId,source_run_id AS sourceRunId,version,title,body,enabled FROM bot_guides WHERE bot_id=? ORDER BY rowid DESC`,
      )
      .all(bot.id)
      .map((row) => ({ ...row, enabled: Boolean(row.enabled) }) as BotGuide);
  }
  saveGuide(bot: Bot, g: BotGuide) {
    return g.version === 1
      ? this.db
          .prepare(
            "INSERT INTO bot_guides(id,bot_id,project_id,source_run_id,version,title,body,enabled) VALUES(:guideId,:botId,:projectId,:sourceRunId,1,:title,:body,:enabled)",
          )
          .run({
            guideId: g.id,
            botId: bot.id,
            projectId: g.projectId,
            sourceRunId: g.sourceRunId,
            title: g.title,
            body: g.body,
            enabled: Number(g.enabled),
          }).changes === 1
      : this.db
          .prepare(
            "UPDATE bot_guides SET title=:title,body=:body,enabled=:enabled,version=version+1 WHERE bot_id=:botId AND id=:guideId AND version=:version",
          )
          .run({
            title: g.title,
            body: g.body,
            enabled: Number(g.enabled),
            botId: bot.id,
            guideId: g.id,
            version: g.version - 1,
          }).changes === 1;
  }
  removeGuide(bot: Bot, id: string, version: number) {
    return (
      this.db
        .prepare("DELETE FROM bot_guides WHERE bot_id=:botId AND id=:id AND version=:version")
        .run({ botId: bot.id, id, version }).changes === 1
    );
  }
}
