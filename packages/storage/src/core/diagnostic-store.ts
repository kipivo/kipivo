import type { DatabaseSync } from "node:sqlite";

export class DiagnosticStore {
  constructor(private readonly db: DatabaseSync) {}

  stats(): {
    tableCounts: Record<string, number>;
    outboxByStatus: Record<string, number>;
  } {
    const tables = [
      "workspaces",
      "projects",
      "tasks",
      "runs",
      "approvals",
      "checkpoints",
      "artifacts",
      "pty_sessions",
      "command_receipts",
      "workspace_events",
      "outbox",
      "goals",
      "goal_tasks",
      "goal_progress",
      "routines",
      "memory_entries",
      "review_comments",
    ] as const;

    const tableCounts: Record<string, number> = {};
    for (const table of tables) {
      const row = this.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
        count: number;
      };
      tableCounts[table] = row.count;
    }

    const outboxRows = this.db
      .prepare("SELECT status, COUNT(*) AS count FROM outbox GROUP BY status")
      .all() as Array<{ status: string; count: number }>;
    const outboxByStatus: Record<string, number> = {
      pending: 0,
      dispatched: 0,
      acked: 0,
      failed: 0,
    };
    for (const row of outboxRows) {
      outboxByStatus[row.status] = row.count;
    }

    return { tableCounts, outboxByStatus };
  }
}
