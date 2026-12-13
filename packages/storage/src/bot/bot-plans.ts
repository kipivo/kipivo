import type { DatabaseSync } from "node:sqlite";
import type { BotPlan, BotPlanReceipt } from "@kipivo/protocol/domain";

export const BOT_PLANS_SQL = `
CREATE TABLE IF NOT EXISTS bot_plans (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  next_at TEXT GENERATED ALWAYS AS (json_extract(body,'$.nextAt')),
  paused TEXT GENERATED ALWAYS AS (json_extract(body,'$.paused')),
  FOREIGN KEY(workspace_id,bot_id) REFERENCES bots(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_plans_due ON bot_plans(next_at) WHERE paused IS NULL;
CREATE TABLE IF NOT EXISTS bot_plan_receipts (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  plan_id TEXT NOT NULL REFERENCES bot_plans(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  notified_at TEXT,
  body TEXT NOT NULL CHECK(json_valid(body)),
  status TEXT GENERATED ALWAYS AS (json_extract(body,'$.status')),
  UNIQUE(plan_id,request_key)
);
CREATE INDEX IF NOT EXISTS bot_plan_receipts_history ON bot_plan_receipts(plan_id,seq);
CREATE INDEX IF NOT EXISTS bot_plan_receipts_status ON bot_plan_receipts(status,seq);
`;

type Scope = Pick<BotPlan, "workspaceId" | "botId">;
function decode<T>(row: Record<string, unknown>): T {
  return JSON.parse(String(row.body)) as T;
}

export class BotPlanStore {
  constructor(private readonly db: DatabaseSync) {}
  snapshot(workspaceId: string, projectId: string) {
    // Project only the fields used by the local monitor. Summaries, prompts and approval payloads stay in SQLite.
    const runs = this.db
      .prepare(`SELECT id,task_id AS taskId,status,updated_at AS updatedAt,
      json_extract(last_check_json,'$.status') AS checkStatus,
      json_extract(last_check_json,'$.checkId') AS checkId
      FROM runs WHERE workspace_id=? AND project_id=?
      ORDER BY created_at DESC,rowid DESC LIMIT 50`)
      .all(workspaceId, projectId) as unknown as Array<{
      id: string;
      taskId: string;
      status: string;
      updatedAt: string;
      checkStatus: string | null;
      checkId: string | null;
    }>;
    const approvals = this.db
      .prepare(`SELECT a.id,a.run_id AS runId,a.expires_at AS expiresAt
      FROM approvals a JOIN runs r ON r.id=a.run_id AND r.execution_id=a.execution_id AND r.workspace_id=a.workspace_id
      WHERE a.workspace_id=? AND r.project_id=? AND a.status='pending' ORDER BY a.created_at,a.rowid`)
      .all(workspaceId, projectId) as unknown as Array<{
      id: string;
      runId: string;
      expiresAt: string;
    }>;
    return { runs, approvals };
  }
  list(scope: Scope) {
    return this.db
      .prepare("SELECT body FROM bot_plans WHERE workspace_id=? AND bot_id=? ORDER BY rowid DESC")
      .all(scope.workspaceId, scope.botId)
      .map(decode<BotPlan>);
  }
  listWorkspace(workspaceId: string) {
    return this.db
      .prepare("SELECT body FROM bot_plans WHERE workspace_id=? ORDER BY rowid")
      .all(workspaceId)
      .map(decode<BotPlan>);
  }
  get(id: string) {
    const row = this.db.prepare("SELECT body FROM bot_plans WHERE id=?").get(id);
    return row && decode<BotPlan>(row);
  }
  insert(plan: BotPlan) {
    this.db
      .prepare("INSERT INTO bot_plans(id,workspace_id,bot_id,body) VALUES(?,?,?,?)")
      .run(plan.id, plan.workspaceId, plan.botId, JSON.stringify(plan));
  }
  update(plan: BotPlan) {
    this.db
      .prepare("UPDATE bot_plans SET body=? WHERE workspace_id=? AND bot_id=? AND id=?")
      .run(JSON.stringify(plan), plan.workspaceId, plan.botId, plan.id);
    return plan;
  }
  remove(plan: BotPlan) {
    return (
      this.db
        .prepare("DELETE FROM bot_plans WHERE workspace_id=? AND bot_id=? AND id=?")
        .run(plan.workspaceId, plan.botId, plan.id).changes === 1
    );
  }
  pauseFolder(workspaceId: string, botId: string, projectId: string) {
    for (const plan of this.list({ workspaceId, botId })) {
      if (plan.projectId === projectId) this.pause(plan, "folder_missing");
    }
  }
  pauseWorkspace(workspaceId: string) {
    for (const plan of this.listWorkspace(workspaceId)) this.pause(plan, "restored");
  }
  pause(plan: BotPlan, paused: NonNullable<BotPlan["paused"]>) {
    this.cancelPending(plan.id, paused);
    return this.update({ ...plan, paused, version: plan.version + 1 });
  }
  due(now: string) {
    return this.db
      .prepare("SELECT body FROM bot_plans WHERE paused IS NULL AND next_at<=? ORDER BY next_at")
      .all(now)
      .map(decode<BotPlan>);
  }
  findRequest(planId: string, key: string) {
    const row = this.db
      .prepare("SELECT body FROM bot_plan_receipts WHERE plan_id=? AND request_key=?")
      .get(planId, key);
    return row && decode<BotPlanReceipt>(row);
  }
  register(receipt: BotPlanReceipt, key: string) {
    this.db
      .prepare("INSERT INTO bot_plan_receipts(id,plan_id,request_key,body) VALUES (?,?,?,?)")
      .run(receipt.id, receipt.planId, key, JSON.stringify(receipt));
  }
  save(receipt: BotPlanReceipt) {
    this.db
      .prepare("UPDATE bot_plan_receipts SET body=? WHERE id=? AND plan_id=?")
      .run(JSON.stringify(receipt), receipt.id, receipt.planId);
    return receipt;
  }
  claimNotification(id: string, now: string) {
    return (
      this.db
        .prepare("UPDATE bot_plan_receipts SET notified_at=? WHERE id=? AND notified_at IS NULL")
        .run(now, id).changes === 1
    );
  }
  receipt(id: string) {
    const row = this.db.prepare("SELECT body FROM bot_plan_receipts WHERE id=?").get(id);
    return row && decode<BotPlanReceipt>(row);
  }
  pending(planId?: string) {
    return this.db
      .prepare(
        "SELECT body FROM bot_plan_receipts WHERE status='pending' AND (? IS NULL OR plan_id=?) ORDER BY seq",
      )
      .all(planId ?? null, planId ?? null)
      .map(decode<BotPlanReceipt>);
  }
  cancelPending(planId: string, reason: BotPlanReceipt["reason"]) {
    for (const r of this.pending(planId)) this.save({ ...r, status: "skipped", reason });
  }
  history(planId: string, before?: string) {
    return this.db
      .prepare(
        `SELECT body FROM bot_plan_receipts WHERE plan_id=? AND (? IS NULL OR seq<(SELECT seq FROM bot_plan_receipts WHERE id=? AND plan_id=?)) ORDER BY seq DESC LIMIT 50`,
      )
      .all(planId, before ?? null, before ?? null, planId)
      .map(decode<BotPlanReceipt>);
  }
  reports(
    scope: Scope,
    filter: {
      threadId?: string;
      unreadOnly?: boolean;
      before?: string;
      openProjectId?: string;
    } = {},
  ) {
    const { threadId, unreadOnly, before, openProjectId } = filter;
    return this.db
      .prepare(`SELECT r.body FROM bot_plan_receipts r JOIN bot_plans p ON p.id=r.plan_id
      WHERE p.workspace_id=? AND p.bot_id=? AND r.status='reported'
      AND NOT EXISTS (SELECT 1 FROM bot_thread_settings t WHERE t.bot_id=p.bot_id
        AND t.thread_id=json_extract(r.body,'$.threadId') AND t.archived=1)
      AND (? IS NULL OR json_extract(r.body,'$.threadId')=?)
      AND (?=0 OR json_extract(r.body,'$.readAt') IS NULL)
      AND (? IS NULL OR (json_extract(r.body,'$.projectId')=? AND EXISTS(SELECT 1 FROM json_each(r.body,'$.findings') WHERE json_extract(value,'$.resolved')=0)))
      AND (? IS NULL OR r.seq<(SELECT seq FROM bot_plan_receipts WHERE id=?))
      ORDER BY r.seq DESC LIMIT ?`)
      .all(
        scope.workspaceId,
        scope.botId,
        threadId ?? null,
        threadId ?? null,
        unreadOnly ? 1 : 0,
        openProjectId ?? null,
        openProjectId ?? null,
        before ?? null,
        before ?? null,
        openProjectId ? -1 : 50,
      )
      .map(decode<BotPlanReceipt>);
  }
}
