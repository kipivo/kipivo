import type { DatabaseSync } from "node:sqlite";
import type { Workspace } from "@kipivo/protocol/domain";
import type { SearchStore } from "./search-store.js";

export class WorkspaceStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly search: Pick<SearchStore, "upsert">,
  ) {}

  insert(ws: Workspace): void {
    this.db
      .prepare(
        `INSERT INTO workspaces (
          id, name, created_at, updated_at, version
        ) VALUES (
          :id, :name, :createdAt, :updatedAt, :version
        )`,
      )
      .run({
        id: ws.id,
        name: ws.name,
        createdAt: ws.createdAt,
        updatedAt: ws.updatedAt,
        version: ws.version,
      });
    this.search.upsert({
      entityType: "workspace",
      entityId: ws.id,
      workspaceId: ws.id,
      title: ws.name,
      body: ws.name,
    });
  }

  get(id: string): Workspace | null {
    const row = this.db
      .prepare("SELECT id, name, created_at, updated_at, version FROM workspaces WHERE id = ?")
      .get(id) as WorkspaceRow | undefined;
    return row ? mapWorkspace(row) : null;
  }

  list({ includeBots = true }: { includeBots?: boolean } = {}): Workspace[] {
    const rows = this.db
      .prepare(
        "SELECT id, name, created_at, updated_at, version FROM workspaces WHERE ? OR NOT EXISTS(SELECT 1 FROM bots WHERE workspace_id=workspaces.id) ORDER BY created_at ASC",
      )
      .all(Number(includeBots)) as WorkspaceRow[];
    return rows.map(mapWorkspace);
  }
}

type WorkspaceRow = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  version: number;
};

function mapWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}
