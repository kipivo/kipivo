import type { DatabaseSync } from "node:sqlite";
import type { Task, ModelSelectionMode } from "@kipivo/protocol/domain";
import type { SearchStore } from "./search-store.js";

export class TaskStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly search: Pick<SearchStore, "upsert">,
  ) {}

  insert(task: Task): void {
    this.db
      .prepare(
        `INSERT INTO tasks (
          id, workspace_id, project_id, prompt, model_profile,
          model_selection_mode, created_at, updated_at, version
        ) VALUES (
          :id, :workspaceId, :projectId, :prompt, :modelProfile,
          :modelSelectionMode, :createdAt, :updatedAt, :version
        )`,
      )
      .run({
        id: task.id,
        workspaceId: task.workspaceId,
        projectId: task.projectId,
        prompt: task.prompt,
        modelProfile: task.modelProfile ?? null,
        modelSelectionMode: task.modelSelectionMode ?? null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        version: task.version,
      });
    this.search.upsert({
      entityType: "task",
      entityId: task.id,
      workspaceId: task.workspaceId,
      title: task.id,
      body: task.prompt,
    });
  }

  get(id: string): Task | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, prompt, model_profile, model_selection_mode, created_at, updated_at, version FROM tasks WHERE id = ?",
      )
      .get(id) as TaskRow | undefined;
    return row ? mapTask(row) : null;
  }

  list(workspaceId: string): Task[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, prompt, model_profile, model_selection_mode, created_at, updated_at, version FROM tasks WHERE workspace_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(workspaceId) as TaskRow[];
    return rows.map(mapTask);
  }
}

type TaskRow = {
  id: string;
  workspace_id: string;
  project_id: string;
  prompt: string;
  model_profile: string | null;
  model_selection_mode: ModelSelectionMode | null;
  created_at: string;
  updated_at: string;
  version: number;
};

function mapTask(row: TaskRow): Task {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    prompt: row.prompt,
    ...(row.model_profile ? { modelProfile: row.model_profile } : {}),
    ...(row.model_selection_mode ? { modelSelectionMode: row.model_selection_mode } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}
