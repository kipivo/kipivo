import type { DatabaseSync } from "node:sqlite";
export interface SearchHit {
  entityType: string;
  entityId: string;
  workspaceId: string;
  title: string;
  snippet: string;
}

export interface SearchDocumentInput {
  entityType: string;
  entityId: string;
  workspaceId: string;
  title: string;
  body: string;
}
export interface SearchWorkspaceQuery {
  workspaceId: string;
  query: string;
  limit?: number;
}

export class SearchStore {
  constructor(private readonly db: DatabaseSync) {}

  upsert({ entityType, entityId, workspaceId, title, body }: SearchDocumentInput): void {
    this.db
      .prepare("DELETE FROM search_fts WHERE entity_type = :entityType AND entity_id = :entityId")
      .run({ entityType, entityId });
    this.db
      .prepare(
        `INSERT INTO search_fts (
          entity_type, entity_id, workspace_id, title, body
        ) VALUES (
          :entityType, :entityId, :workspaceId, :title, :body
        )`,
      )
      .run({ entityType, entityId, workspaceId, title, body });
  }

  query({ workspaceId, query, limit = 20 }: SearchWorkspaceQuery): SearchHit[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const safeQuery = trimmed
      .split(/\s+/)
      .map((term) => `"${term.replaceAll('"', '""')}"`)
      .join(" ");

    const rows = this.db
      .prepare(
        `SELECT entity_type, entity_id, workspace_id, title,
                snippet(search_fts, 4, '[', ']', '...', 16) AS snippet
         FROM search_fts
         WHERE workspace_id = :workspaceId AND search_fts MATCH :safeQuery
         LIMIT :limit`,
      )
      .all({ workspaceId, safeQuery, limit }) as Array<{
      entity_type: string;
      entity_id: string;
      workspace_id: string;
      title: string;
      snippet: string;
    }>;

    return rows.map((row) => ({
      entityType: row.entity_type,
      entityId: row.entity_id,
      workspaceId: row.workspace_id,
      title: row.title,
      snippet: row.snippet,
    }));
  }
}
