import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotJob, Bot } from "@kipivo/protocol/domain";
export const BOT_JOBS_SQL = `
CREATE TABLE IF NOT EXISTS bot_jobs (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 status TEXT GENERATED ALWAYS AS (json_extract(body,'$.status')),
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_jobs_scope ON bot_jobs(workspace_id,bot_id);
CREATE INDEX IF NOT EXISTS bot_jobs_status ON bot_jobs(status);
`;
const decode = (row: Record<string, unknown>) => JSON.parse(String(row.body)) as BotJob;
export class BotJobStore {
  constructor(private readonly db: DatabaseSync) {}
  insert(job: BotJob) {
    this.db
      .prepare(
        "INSERT INTO bot_jobs(id,workspace_id,bot_id,body) VALUES(:jobId,:workspaceId,:botId,:job)",
      )
      .run({
        jobId: job.id,
        workspaceId: job.workspaceId,
        botId: job.botId,
        job: JSON.stringify(job),
      });
  }
  get(id: string) {
    const row = this.db.prepare("SELECT body FROM bot_jobs WHERE id=?").get(id);
    return row && decode(row);
  }
  list(workspaceId: string, botId: string) {
    return this.db
      .prepare(
        "SELECT body FROM bot_jobs WHERE workspace_id=:workspaceId AND bot_id=:botId ORDER BY rowid DESC",
      )
      .all({ workspaceId, botId })
      .map(decode);
  }
  thread(workspaceId: string, botId: string, threadId: string) {
    return this.db
      .prepare(`SELECT body FROM bot_jobs WHERE workspace_id=:workspaceId AND bot_id=:botId AND json_extract(body,'$.threadId')=:threadId
    AND status!='cancelled' ORDER BY status='completed',json_extract(body,'$.updatedAt') DESC,rowid DESC LIMIT 5`)
      .all({ workspaceId, botId, threadId })
      .map(decode);
  }
  monitoring() {
    return this.db
      .prepare(
        "SELECT body FROM bot_jobs WHERE status NOT IN ('completed','cancelled','draft') ORDER BY rowid",
      )
      .all()
      .map(decode);
  }
  update(job: BotJob) {
    if (
      this.db
        .prepare(
          "UPDATE bot_jobs SET body=:job WHERE id=:jobId AND workspace_id=:workspaceId AND bot_id=:botId AND json_extract(body,'$.version')=:version",
        )
        .run({
          job: JSON.stringify(job),
          jobId: job.id,
          workspaceId: job.workspaceId,
          botId: job.botId,
          version: job.version - 1,
        }).changes !== 1
    )
      throw new Error("BOT_JOB_CONFLICT");
  }
  pauseScope(bot: Pick<Bot, "id" | "workspaceId">, threadId?: string) {
    for (const job of this.monitoring()) {
      if (
        (job.botId === bot.id &&
          job.workspaceId === bot.workspaceId &&
          (!threadId || job.threadId === threadId)) ||
        job.steps.some(
          (s) =>
            s.botId === bot.id &&
            s.workspaceId === bot.workspaceId &&
            (!threadId || s.threadId === threadId),
        )
      )
        this.pause(job);
    }
  }
  pauseAll() {
    for (const job of this.monitoring()) this.pause(job);
  }
  private pause(job: BotJob) {
    const now = new Date().toISOString();
    const paused: BotJob = {
      ...job,
      digest: "",
      status: "paused",
      version: job.version + 1,
      updatedAt: now,
      events: [...job.events, { state: "scope_paused", at: now }],
    };
    paused.digest = createHash("sha256").update(JSON.stringify(paused)).digest("hex");
    this.update(paused);
    this.db
      .prepare(
        "UPDATE goals SET state='paused',updated_at=:now,revision=revision+1 WHERE workspace_id=:workspaceId AND id=:jobId",
      )
      .run({ now, workspaceId: job.workspaceId, jobId: job.id });
  }
}
