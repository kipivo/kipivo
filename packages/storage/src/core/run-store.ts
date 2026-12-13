import type { DatabaseSync } from "node:sqlite";
import type {
  Run,
  RunStatus,
  ExecutorMode,
  ModelSelectionMode,
  UpdateRunStateInput,
} from "@kipivo/protocol/domain";

export class RunStore {
  constructor(private readonly db: DatabaseSync) {}

  insert(run: Run): void {
    this.db
      .prepare(
        `INSERT INTO runs (
          id, workspace_id, task_id, project_id, execution_id,
          environment, status, executor_mode, mode, harness_state,
          retry_blocked, last_check_json, head_sha, summary, model_profile,
          model_selection_mode, resolved_profile_name, resolved_provider, resolved_model_id, parent_run_id,
          fork_from_checkpoint_id, base_sha, worktree_path, created_at, updated_at,
          version
        ) VALUES (
          :id, :workspaceId, :taskId, :projectId, :executionId,
          :environment, :status, :executorMode, :mode, :harnessState,
          :retryBlocked, :lastCheckJson, :headSha, :summary, :modelProfile,
          :modelSelectionMode, :resolvedProfileName, :resolvedProvider, :resolvedModelId, :parentRunId,
          :forkFromCheckpointId, :baseSha, :worktreePath, :createdAt, :updatedAt,
          :version
        )`,
      )
      .run({
        id: run.id,
        workspaceId: run.workspaceId,
        taskId: run.taskId,
        projectId: run.projectId,
        executionId: run.executionId,
        environment: run.environment ?? null,
        status: run.status,
        executorMode: run.executorMode,
        mode: run.mode ?? "agent",
        harnessState: run.harnessState ?? "idle",
        retryBlocked: Number(run.retryBlocked ?? false),
        lastCheckJson: run.lastCheck ? JSON.stringify(run.lastCheck) : null,
        headSha: run.headSha ?? null,
        summary: run.summary ?? null,
        modelProfile: run.modelProfile ?? null,
        modelSelectionMode: run.modelSelectionMode ?? null,
        resolvedProfileName: run.resolvedProfileName ?? null,
        resolvedProvider: run.resolvedProvider ?? null,
        resolvedModelId: run.resolvedModelId ?? null,
        parentRunId: run.parentRunId,
        forkFromCheckpointId: run.forkFromCheckpointId,
        baseSha: run.baseSha ?? null,
        worktreePath: run.worktreePath ?? null,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        version: run.version,
      });
  }

  get(id: string): Run | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, task_id, project_id, execution_id, environment, status, executor_mode, mode,harness_state,retry_blocked,last_check_json,head_sha,summary,
                model_profile, model_selection_mode, resolved_profile_name, resolved_provider, resolved_model_id,
                parent_run_id, fork_from_checkpoint_id, base_sha, worktree_path, created_at, updated_at, version
         FROM runs WHERE id = ?`,
      )
      .get(id) as RunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  getByExecutionId(executionId: string): Run | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, task_id, project_id, execution_id, environment, status, executor_mode, mode,harness_state,retry_blocked,last_check_json,head_sha,summary,
                model_profile, model_selection_mode, resolved_profile_name, resolved_provider, resolved_model_id,
                parent_run_id, fork_from_checkpoint_id, base_sha, worktree_path, created_at, updated_at, version
         FROM runs WHERE execution_id = ?`,
      )
      .get(executionId) as RunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  listByStatuses(statuses: readonly RunStatus[]): Run[] {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, task_id, project_id, execution_id, environment, status, executor_mode, mode,harness_state,retry_blocked,last_check_json,head_sha,summary,
                model_profile, model_selection_mode, resolved_profile_name, resolved_provider, resolved_model_id,
                parent_run_id, fork_from_checkpoint_id, base_sha, worktree_path, created_at, updated_at, version
         FROM runs WHERE status IN (${placeholders}) ORDER BY created_at ASC`,
      )
      .all(...statuses) as unknown as RunRow[];
    return rows.map(mapRunRow);
  }

  updateState({ id, expectedVersion, patch }: UpdateRunStateInput): Run | null {
    const result = this.db
      .prepare(
        `UPDATE runs
         SET status = :status,
             harness_state = COALESCE(:harnessState, harness_state),
             retry_blocked = COALESCE(:retryBlocked, retry_blocked),
             last_check_json = COALESCE(:lastCheckJson, last_check_json),
             head_sha = COALESCE(:headSha, head_sha),
             summary = COALESCE(:summary, summary),
             worktree_path = COALESCE(:worktreePath, worktree_path),
             base_sha = COALESCE(:baseSha, base_sha),
             resolved_profile_name = COALESCE(:resolvedProfileName, resolved_profile_name),
             resolved_provider = COALESCE(:resolvedProvider, resolved_provider),
             resolved_model_id = COALESCE(:resolvedModelId, resolved_model_id),
             updated_at = :updatedAt,
             version = version + 1
         WHERE id = :id AND version = :expectedVersion`,
      )
      .run({
        status: patch.status,
        harnessState: patch.harnessState ?? null,
        retryBlocked: patch.retryBlocked === undefined ? null : Number(patch.retryBlocked),
        lastCheckJson: patch.lastCheck ? JSON.stringify(patch.lastCheck) : null,
        headSha: patch.headSha ?? null,
        summary: patch.summary ?? null,
        worktreePath: patch.worktreePath ?? null,
        baseSha: patch.baseSha ?? null,
        resolvedProfileName: patch.resolvedProfileName ?? null,
        resolvedProvider: patch.resolvedProvider ?? null,
        resolvedModelId: patch.resolvedModelId ?? null,
        updatedAt: patch.updatedAt,
        id,
        expectedVersion,
      });
    if (result.changes === 0) return null;
    return this.get(id);
  }

  list(workspaceId: string): Run[] {
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as RunRow[];
    return rows.map(mapRunRow);
  }
}
interface RunRow {
  environment: Run["environment"] | null;
  id: string;
  workspace_id: string;
  task_id: string;
  project_id: string;
  execution_id: string;
  status: RunStatus;
  executor_mode: ExecutorMode;
  mode: NonNullable<Run["mode"]>;
  harness_state: NonNullable<Run["harnessState"]>;
  retry_blocked: number;
  last_check_json: string | null;
  head_sha: string | null;
  summary: string | null;
  model_profile: string | null;
  model_selection_mode: ModelSelectionMode | null;
  resolved_profile_name: string | null;
  resolved_provider: string | null;
  resolved_model_id: string | null;
  parent_run_id: string | null;
  fork_from_checkpoint_id: string | null;
  base_sha: string | null;
  worktree_path: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

function mapRunRow(row: RunRow): Run {
  return {
    ...(row.environment ? { environment: row.environment } : {}),
    id: row.id,
    workspaceId: row.workspace_id,
    taskId: row.task_id,
    projectId: row.project_id,
    executionId: row.execution_id,
    status: row.status,
    executorMode: row.executor_mode,
    mode: row.mode,
    harnessState: row.harness_state,
    retryBlocked: Boolean(row.retry_blocked),
    ...(row.last_check_json ? { lastCheck: JSON.parse(row.last_check_json) } : {}),
    ...(row.head_sha ? { headSha: row.head_sha } : {}),
    ...(row.summary ? { summary: row.summary } : {}),
    ...(row.model_profile ? { modelProfile: row.model_profile } : {}),
    ...(row.model_selection_mode ? { modelSelectionMode: row.model_selection_mode } : {}),
    ...(row.resolved_profile_name ? { resolvedProfileName: row.resolved_profile_name } : {}),
    ...(row.resolved_provider ? { resolvedProvider: row.resolved_provider } : {}),
    ...(row.resolved_model_id ? { resolvedModelId: row.resolved_model_id } : {}),
    parentRunId: row.parent_run_id,
    forkFromCheckpointId: row.fork_from_checkpoint_id,
    ...(row.base_sha ? { baseSha: row.base_sha } : {}),
    ...(row.worktree_path ? { worktreePath: row.worktree_path } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}
