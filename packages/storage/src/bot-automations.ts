import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Bot,
  BotAutomation,
  BotAutomationReason,
  BotAutomationReceipt,
} from "@kipivo/protocol/domain";

export const BOT_AUTOMATIONS_SQL = `
CREATE TABLE IF NOT EXISTS bot_automations (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 status TEXT GENERATED ALWAYS AS (json_extract(body,'$.status')),
 next_at TEXT GENERATED ALWAYS AS (json_extract(body,'$.nextAt')),
 grant_digest TEXT,
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_automations_scope ON bot_automations(workspace_id,bot_id);
CREATE INDEX IF NOT EXISTS bot_automations_due ON bot_automations(next_at) WHERE status='enabled';
CREATE TABLE IF NOT EXISTS bot_automation_receipts (
 seq INTEGER PRIMARY KEY,
 id TEXT NOT NULL UNIQUE,
 automation_id TEXT NOT NULL REFERENCES bot_automations(id) ON DELETE CASCADE,
 scheduled_for TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),
 completed_at TEXT GENERATED ALWAYS AS (json_extract(body,'$.completedAt')),
 UNIQUE(automation_id,scheduled_for)
);
CREATE INDEX IF NOT EXISTS bot_automation_history ON bot_automation_receipts(automation_id,seq);
CREATE INDEX IF NOT EXISTS bot_automation_pending ON bot_automation_receipts(automation_id) WHERE completed_at IS NULL;
`;
const decode = <T>(row: Record<string, unknown>) => JSON.parse(String(row.body)) as T;

export class BotAutomationStore {
  constructor(private readonly db: DatabaseSync) {}
  list(workspaceId: string, botId: string) {
    return this.db
      .prepare(
        "SELECT body FROM bot_automations WHERE workspace_id=? AND bot_id=? AND status!='removed' ORDER BY rowid DESC",
      )
      .all(workspaceId, botId)
      .map(decode<BotAutomation>);
  }
  get(id: string) {
    const row = this.db.prepare("SELECT body FROM bot_automations WHERE id=?").get(id);
    return row && decode<BotAutomation>(row);
  }
  workspaceCursor(workspaceId: string) {
    return Number(
      this.db
        .prepare("SELECT last_seq FROM workspace_seq_counters WHERE workspace_id=?")
        .get(workspaceId)?.last_seq ?? 0,
    );
  }
  // Coalesce to the newest unresolved failure for this exact project. Rechecked
  // runs, old executions and runs launched by automations are not new work.
  latestFailure(workspaceId: string, projectId: string, after: number) {
    return this.db
      .prepare(`SELECT r.id AS sourceRunId,json_extract(r.last_check_json,'$.checkId') AS checkId
      FROM workspace_events e JOIN runs r ON r.id=e.entity_id AND r.workspace_id=e.workspace_id
      WHERE e.workspace_id=? AND e.workspace_seq>? AND r.project_id=? AND e.entity_type='run' AND e.kind='check.failed'
      AND r.status!='merged' AND json_extract(r.last_check_json,'$.status')='failed'
      AND json_extract(r.last_check_json,'$.checkId')=json_extract(e.payload_json,'$.checkId')
      AND NOT EXISTS(SELECT 1 FROM bot_automation_receipts a WHERE json_extract(a.body,'$.runId')=r.id)
      ORDER BY e.workspace_seq DESC LIMIT 1`)
      .get(workspaceId, after, projectId) as { sourceRunId: string; checkId: string } | undefined;
  }
  triggerForRun(workspaceId: string, botId: string, projectId: string, runId: string) {
    const receipt = this.db
      .prepare(`SELECT a.body FROM bot_turns t JOIN bot_automation_receipts a ON a.id=t.request_id
      WHERE t.workspace_id=? AND t.bot_id=? AND t.run_id=? AND json_extract(a.body,'$.turnId')=t.id
      AND json_extract(a.body,'$.projectId')=?`)
      .get(workspaceId, botId, runId, projectId);
    return receipt ? decode<BotAutomationReceipt>(receipt).trigger : undefined;
  }
  private sign(record: BotAutomation) {
    record.digest = createHash("sha256")
      .update(JSON.stringify({ ...record, digest: "" }))
      .digest("hex");
    return record;
  }
  insert(record: BotAutomation) {
    this.db
      .prepare("INSERT INTO bot_automations(id,workspace_id,bot_id,body) VALUES (?,?,?,?)")
      .run(record.id, record.workspaceId, record.botId, JSON.stringify(this.sign(record)));
    return record;
  }
  update(record: BotAutomation, at: string, grant?: string) {
    const next = this.sign({ ...record, version: record.version + 1, updatedAt: at });
    const { changes } = this.db
      .prepare(`UPDATE bot_automations SET body=?,grant_digest=CASE WHEN ?='enabled' THEN COALESCE(?,grant_digest) ELSE NULL END
     WHERE id=? AND workspace_id=? AND bot_id=? AND json_extract(body,'$.version')=?`)
      .run(
        JSON.stringify(next),
        next.status,
        grant ?? null,
        next.id,
        next.workspaceId,
        next.botId,
        record.version,
      );
    if (changes !== 1) throw new Error("BOT_AUTOMATION_CONFLICT");
    return next;
  }
  grant(id: string) {
    return this.db
      .prepare("SELECT grant_digest FROM bot_automations WHERE id=? AND status='enabled'")
      .get(id)?.grant_digest;
  }
  enabled() {
    return this.db
      .prepare("SELECT body FROM bot_automations WHERE status='enabled' ORDER BY next_at,rowid")
      .all()
      .map(decode<BotAutomation>);
  }
  pause(record: BotAutomation, reason: BotAutomationReason, at: string) {
    return this.update({ ...record, status: "paused", reason }, at);
  }
  pauseScope(bot: Pick<Bot, "id" | "workspaceId">, threadId?: string) {
    for (const a of this.list(bot.workspaceId, bot.id))
      if (a.status === "enabled" && (!threadId || threadId === a.threadId))
        this.pause(a, "scope_changed", new Date().toISOString());
  }
  pauseFolder(workspaceId: string, botId: string, projectId: string) {
    for (const a of this.list(workspaceId, botId))
      if (a.status === "enabled" && a.projectId === projectId)
        this.pause(a, "scope_changed", new Date().toISOString());
  }
  pauseAll() {
    for (const a of this.enabled()) this.pause(a, "restored", new Date().toISOString());
  }
  history(automationId: string, before?: string) {
    return this.db
      .prepare(
        `SELECT body FROM bot_automation_receipts WHERE automation_id=? AND (? IS NULL OR seq<(SELECT seq FROM bot_automation_receipts WHERE id=? AND automation_id=?)) ORDER BY seq DESC LIMIT 50`,
      )
      .all(automationId, before ?? null, before ?? null, automationId)
      .map(decode<BotAutomationReceipt>);
  }
  pending() {
    return this.db
      .prepare("SELECT body FROM bot_automation_receipts WHERE completed_at IS NULL")
      .all()
      .map(decode<BotAutomationReceipt>);
  }
  receipt(id: string) {
    const row = this.db.prepare("SELECT body FROM bot_automation_receipts WHERE id=?").get(id);
    return row && decode<BotAutomationReceipt>(row);
  }
  register(receipt: BotAutomationReceipt) {
    return (
      this.db
        .prepare(
          "INSERT INTO bot_automation_receipts(id,automation_id,scheduled_for,body) VALUES(?,?,?,?) ON CONFLICT(automation_id,scheduled_for) DO NOTHING",
        )
        .run(receipt.id, receipt.automationId, receipt.scheduledFor, JSON.stringify(receipt))
        .changes === 1
    );
  }
  save(receipt: BotAutomationReceipt) {
    this.db
      .prepare(
        "UPDATE bot_automation_receipts SET body=? WHERE id=? AND automation_id=? AND completed_at IS NULL",
      )
      .run(JSON.stringify(receipt), receipt.id, receipt.automationId);
  }
}
