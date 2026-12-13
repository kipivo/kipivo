import type { DatabaseSync } from "node:sqlite";
import type { Project, ProjectKind } from "@kipivo/protocol/domain";
import type { SearchStore } from "./search-store.js";

export class ProjectStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly search: Pick<SearchStore, "upsert">,
  ) {}

  insert(project: Project): void {
    this.db
      .prepare(
        `INSERT INTO projects (
          id, workspace_id, name, kind, root_path,
          default_branch, created_at, updated_at, version
        ) VALUES (
          :id, :workspaceId, :name, :kind, :rootPath,
          :defaultBranch, :createdAt, :updatedAt, :version
        )`,
      )
      .run({
        id: project.id,
        workspaceId: project.workspaceId,
        name: project.name,
        kind: project.kind,
        rootPath: project.rootPath,
        defaultBranch: project.defaultBranch ?? null,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        version: project.version,
      });
    this.search.upsert({
      entityType: "project",
      entityId: project.id,
      workspaceId: project.workspaceId,
      title: project.name,
      body: `${project.kind} ${project.rootPath}`,
    });
  }

  get(id: string): Project | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, name, kind, root_path, default_branch, created_at, updated_at, version FROM projects WHERE id = ?",
      )
      .get(id) as ProjectRow | undefined;
    return row ? mapProject(row) : null;
  }

  list(workspaceId: string): Project[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, name, kind, root_path, default_branch, created_at, updated_at, version FROM projects WHERE workspace_id = ? ORDER BY created_at ASC",
      )
      .all(workspaceId) as ProjectRow[];
    return rows.map(mapProject);
  }
}

type ProjectRow = {
  id: string;
  workspace_id: string;
  name: string;
  kind: ProjectKind;
  root_path: string;
  default_branch: string | null;
  created_at: string;
  updated_at: string;
  version: number;
};

function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    kind: row.kind,
    rootPath: row.root_path,
    ...(row.default_branch ? { defaultBranch: row.default_branch } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}
