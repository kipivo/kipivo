import type { DatabaseSync } from "node:sqlite";
import type { Artifact } from "@kipivo/protocol/domain";

export class ArtifactStore {
  constructor(private readonly db: DatabaseSync) {}

  insert(artifact: Artifact): void {
    this.db
      .prepare(
        `INSERT INTO artifacts (
          id, workspace_id, run_id, mime_type, byte_size,
          sha256, created_at
        ) VALUES (
          :id, :workspaceId, :runId, :mimeType, :byteSize,
          :sha256, :createdAt
        )`,
      )
      .run({
        id: artifact.id,
        workspaceId: artifact.workspaceId,
        runId: artifact.runId ?? null,
        mimeType: artifact.mimeType,
        byteSize: artifact.byteSize,
        sha256: artifact.sha256,
        createdAt: artifact.createdAt,
      });
  }

  list(workspaceId: string): Artifact[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, mime_type, byte_size, sha256, created_at FROM artifacts WHERE workspace_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(workspaceId) as Array<{
      id: string;
      workspace_id: string;
      run_id: string | null;
      mime_type: string;
      byte_size: number;
      sha256: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      ...(row.run_id ? { runId: row.run_id } : {}),
      mimeType: row.mime_type,
      byteSize: row.byte_size,
      sha256: row.sha256,
      createdAt: row.created_at,
    }));
  }
}
