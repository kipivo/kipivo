import type { DatabaseSync } from "node:sqlite";
import type { Checkpoint } from "@kipivo/protocol/domain";

export class CheckpointStore {
  constructor(private readonly db: DatabaseSync) {}

  insert(checkpoint: Checkpoint): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (
          id, workspace_id, run_id, commit_sha, label,
          created_at
        ) VALUES (
          :id, :workspaceId, :runId, :commitSha, :label,
          :createdAt
        )`,
      )
      .run({
        id: checkpoint.id,
        workspaceId: checkpoint.workspaceId,
        runId: checkpoint.runId,
        commitSha: checkpoint.commitSha,
        label: checkpoint.label,
        createdAt: checkpoint.createdAt,
      });
  }

  get(id: string): Checkpoint | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, commit_sha, label, created_at FROM checkpoints WHERE id = ?",
      )
      .get(id) as CheckpointRow | undefined;
    return row ? mapCheckpoint(row) : null;
  }

  list(workspaceId: string): Checkpoint[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, commit_sha, label, created_at FROM checkpoints WHERE workspace_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(workspaceId) as CheckpointRow[];
    return rows.map(mapCheckpoint);
  }
}

type CheckpointRow = {
  id: string;
  workspace_id: string;
  run_id: string;
  commit_sha: string;
  label: string;
  created_at: string;
};

function mapCheckpoint(row: CheckpointRow): Checkpoint {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    commitSha: row.commit_sha,
    label: row.label,
    createdAt: row.created_at,
  };
}
