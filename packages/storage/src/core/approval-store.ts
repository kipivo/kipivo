import type { DatabaseSync } from "node:sqlite";
import type { Approval, ApprovalStatus, ResolveApprovalInput } from "@kipivo/protocol/domain";
import type { SearchStore } from "./search-store.js";

export class ApprovalStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly search: Pick<SearchStore, "upsert">,
  ) {}

  insert(approval: Approval): void {
    this.db
      .prepare(
        `INSERT INTO approvals (
          id, workspace_id, run_id, execution_id, action_kind,
          summary, digest, status, expires_at, created_at,
          resolved_at, version
        ) VALUES (
          :id, :workspaceId, :runId, :executionId, :actionKind,
          :summary, :digest, :status, :expiresAt, :createdAt,
          :resolvedAt, :version
        )`,
      )
      .run({
        id: approval.id,
        workspaceId: approval.workspaceId,
        runId: approval.runId,
        executionId: approval.executionId,
        actionKind: approval.actionKind,
        summary: approval.summary,
        digest: approval.digest,
        status: approval.status,
        expiresAt: approval.expiresAt,
        createdAt: approval.createdAt,
        resolvedAt: approval.resolvedAt ?? null,
        version: approval.version,
      });
    this.search.upsert({
      entityType: "approval",
      entityId: approval.id,
      workspaceId: approval.workspaceId,
      title: approval.actionKind,
      body: approval.summary,
    });
  }

  get(id: string): Approval | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, run_id, execution_id, action_kind, summary, digest, status,
                expires_at, created_at, resolved_at, version
         FROM approvals WHERE id = ?`,
      )
      .get(id) as ApprovalRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  resolve({ id, expectedVersion, status, resolvedAt }: ResolveApprovalInput): Approval | null {
    const result = this.db
      .prepare(
        `UPDATE approvals
         SET status = :status, resolved_at = :resolvedAt, version = version + 1
         WHERE id = :id AND version = :expectedVersion AND status = 'pending'`,
      )
      .run({ status, resolvedAt, id, expectedVersion });
    if (result.changes === 0) return null;
    return this.get(id);
  }

  list(workspaceId: string): Approval[] {
    const rows = this.db
      .prepare("SELECT * FROM approvals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as ApprovalRow[];
    return rows.map(mapApprovalRow);
  }
}
interface ApprovalRow {
  id: string;
  workspace_id: string;
  run_id: string;
  execution_id: string;
  action_kind: string;
  summary: string;
  digest: string;
  status: ApprovalStatus;
  expires_at: string;
  created_at: string;
  resolved_at: string | null;
  version: number;
}

function mapApprovalRow(row: ApprovalRow): Approval {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    executionId: row.execution_id,
    actionKind: row.action_kind,
    summary: row.summary,
    digest: row.digest,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    ...(row.resolved_at ? { resolvedAt: row.resolved_at } : {}),
    version: row.version,
  };
}
