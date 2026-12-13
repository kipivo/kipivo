import type { DatabaseSync } from "node:sqlite";
import type {
  Approval,
  ApprovalStatus,
  Artifact,
  Checkpoint,
  ExecutorMode,
  ModelSelectionMode,
  PtyOwner,
  PtySession,
  Run,
  RunStatus,
  Task,
} from "@kipivo/protocol/domain";
import type { SearchStore } from "./search-store.js";

export class RunStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly search: Pick<SearchStore, "upsertSearchDocument">,
  ) {}
  // --- Tasks & Runs ---

  insertTask(task: Task): void {
    this.db
      .prepare(
        "INSERT INTO tasks (id, workspace_id, project_id, prompt, model_profile, model_selection_mode, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        task.id,
        task.workspaceId,
        task.projectId,
        task.prompt,
        task.modelProfile ?? null,
        task.modelSelectionMode ?? null,
        task.createdAt,
        task.updatedAt,
        task.version,
      );
    this.search.upsertSearchDocument("task", task.id, task.workspaceId, task.id, task.prompt);
  }

  getTask(id: string): Task | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, prompt, model_profile, model_selection_mode, created_at, updated_at, version FROM tasks WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          workspace_id: string;
          project_id: string;
          prompt: string;
          model_profile: string | null;
          model_selection_mode: ModelSelectionMode | null;
          created_at: string;
          updated_at: string;
          version: number;
        }
      | undefined;
    if (!row) return null;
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

  insertRun(run: Run): void {
    this.db
      .prepare(
        `INSERT INTO runs (
          id, workspace_id, task_id, project_id, execution_id, environment, status, executor_mode, mode,harness_state,retry_blocked,last_check_json,head_sha,summary,
          model_profile, model_selection_mode, resolved_profile_name, resolved_provider, resolved_model_id,
          parent_run_id, fork_from_checkpoint_id, base_sha, worktree_path, created_at, updated_at, version
        ) VALUES (?,?,?,?,?,?,?,?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.workspaceId,
        run.taskId,
        run.projectId,
        run.executionId,
        run.environment ?? null,
        run.status,
        run.executorMode,
        run.mode ?? "agent",
        run.harnessState ?? "idle",
        Number(run.retryBlocked ?? false),
        run.lastCheck ? JSON.stringify(run.lastCheck) : null,
        run.headSha ?? null,
        run.summary ?? null,
        run.modelProfile ?? null,
        run.modelSelectionMode ?? null,
        run.resolvedProfileName ?? null,
        run.resolvedProvider ?? null,
        run.resolvedModelId ?? null,
        run.parentRunId,
        run.forkFromCheckpointId,
        run.baseSha ?? null,
        run.worktreePath ?? null,
        run.createdAt,
        run.updatedAt,
        run.version,
      );
  }

  getRun(id: string): Run | null {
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

  getRunByExecutionId(executionId: string): Run | null {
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

  listRunsByStatuses(statuses: readonly RunStatus[]): Run[] {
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

  updateRunState(
    id: string,
    expectedVersion: number,
    patch: {
      status: RunStatus;
      harnessState?: Run["harnessState"];
      retryBlocked?: boolean;
      lastCheck?: Run["lastCheck"];
      headSha?: string;
      summary?: string;
      worktreePath?: string;
      baseSha?: string;
      resolvedProfileName?: string;
      resolvedProvider?: string;
      resolvedModelId?: string;
      updatedAt: string;
    },
  ): Run | null {
    const result = this.db
      .prepare(
        `UPDATE runs
         SET status = ?,
             harness_state=COALESCE(?,harness_state),
             retry_blocked=COALESCE(?,retry_blocked),
             last_check_json=COALESCE(?,last_check_json),
             head_sha=COALESCE(?,head_sha),
             summary=COALESCE(?,summary),
             worktree_path = COALESCE(?, worktree_path),
             base_sha = COALESCE(?, base_sha),
             resolved_profile_name = COALESCE(?, resolved_profile_name),
             resolved_provider = COALESCE(?, resolved_provider),
             resolved_model_id = COALESCE(?, resolved_model_id),
             updated_at = ?,
             version = version + 1
         WHERE id = ? AND version = ?`,
      )
      .run(
        patch.status,
        patch.harnessState ?? null,
        patch.retryBlocked === undefined ? null : Number(patch.retryBlocked),
        patch.lastCheck ? JSON.stringify(patch.lastCheck) : null,
        patch.headSha ?? null,
        patch.summary ?? null,
        patch.worktreePath ?? null,
        patch.baseSha ?? null,
        patch.resolvedProfileName ?? null,
        patch.resolvedProvider ?? null,
        patch.resolvedModelId ?? null,
        patch.updatedAt,
        id,
        expectedVersion,
      );
    if (result.changes === 0) return null;
    return this.getRun(id);
  }

  // --- Approvals ---

  insertApproval(approval: Approval): void {
    this.db
      .prepare(
        `INSERT INTO approvals (
          id, workspace_id, run_id, execution_id, action_kind, summary, digest, status,
          expires_at, created_at, resolved_at, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        approval.id,
        approval.workspaceId,
        approval.runId,
        approval.executionId,
        approval.actionKind,
        approval.summary,
        approval.digest,
        approval.status,
        approval.expiresAt,
        approval.createdAt,
        approval.resolvedAt ?? null,
        approval.version,
      );
    this.search.upsertSearchDocument(
      "approval",
      approval.id,
      approval.workspaceId,
      approval.actionKind,
      approval.summary,
    );
  }

  getApproval(id: string): Approval | null {
    const row = this.db
      .prepare(
        `SELECT id, workspace_id, run_id, execution_id, action_kind, summary, digest, status,
                expires_at, created_at, resolved_at, version
         FROM approvals WHERE id = ?`,
      )
      .get(id) as ApprovalRow | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  resolveApproval(
    id: string,
    expectedVersion: number,
    status: ApprovalStatus,
    resolvedAt: string,
  ): Approval | null {
    const result = this.db
      .prepare(
        `UPDATE approvals
         SET status = ?, resolved_at = ?, version = version + 1
         WHERE id = ? AND version = ? AND status = 'pending'`,
      )
      .run(status, resolvedAt, id, expectedVersion);
    if (result.changes === 0) return null;
    return this.getApproval(id);
  }

  // --- Checkpoints, Artifacts & PTY Sessions ---

  insertCheckpoint(checkpoint: Checkpoint): void {
    this.db
      .prepare(
        "INSERT INTO checkpoints (id, workspace_id, run_id, commit_sha, label, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        checkpoint.id,
        checkpoint.workspaceId,
        checkpoint.runId,
        checkpoint.commitSha,
        checkpoint.label,
        checkpoint.createdAt,
      );
  }

  getCheckpoint(id: string): Checkpoint | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, commit_sha, label, created_at FROM checkpoints WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          workspace_id: string;
          run_id: string;
          commit_sha: string;
          label: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      runId: row.run_id,
      commitSha: row.commit_sha,
      label: row.label,
      createdAt: row.created_at,
    };
  }

  insertArtifact(artifact: Artifact): void {
    this.db
      .prepare(
        "INSERT INTO artifacts (id, workspace_id, run_id, mime_type, byte_size, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        artifact.id,
        artifact.workspaceId,
        artifact.runId ?? null,
        artifact.mimeType,
        artifact.byteSize,
        artifact.sha256,
        artifact.createdAt,
      );
  }

  insertPtySession(pty: PtySession): void {
    this.db
      .prepare(
        "INSERT INTO pty_sessions (id, workspace_id, run_id, owner, cols, rows, cwd, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        pty.id,
        pty.workspaceId,
        pty.runId ?? null,
        pty.owner,
        pty.cols,
        pty.rows,
        pty.cwd,
        pty.active ? 1 : 0,
        pty.createdAt,
      );
  }

  listActivePtyIds() {
    return this.db
      .prepare("SELECT id FROM pty_sessions WHERE active=1")
      .all()
      .map((row) => String(row.id));
  }

  getPtySession(id: string): PtySession | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, owner, cols, rows, cwd, active, created_at FROM pty_sessions WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          workspace_id: string;
          run_id: string | null;
          owner: PtyOwner;
          cols: number;
          rows: number;
          cwd: string;
          active: number;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      ...(row.run_id ? { runId: row.run_id } : {}),
      owner: row.owner,
      cols: row.cols,
      rows: row.rows,
      cwd: row.cwd,
      active: row.active === 1,
      createdAt: row.created_at,
    };
  }

  updatePtySession(id: string, patch: { cols?: number; rows?: number; active?: boolean }): void {
    this.db
      .prepare(
        `UPDATE pty_sessions
         SET cols = COALESCE(?, cols),
             rows = COALESCE(?, rows),
             active = COALESCE(?, active)
         WHERE id = ?`,
      )
      .run(
        patch.cols ?? null,
        patch.rows ?? null,
        patch.active === undefined ? null : patch.active ? 1 : 0,
        id,
      );
  }

  listProjectTerminals(workspaceId: string, projectId: string) {
    return this.db
      .prepare(`SELECT t.id FROM pty_sessions t JOIN projects p ON p.workspace_id=t.workspace_id AND p.root_path=t.cwd
       WHERE p.id=? AND t.workspace_id=? AND t.active=1 AND t.owner='human' AND t.run_id IS NULL ORDER BY t.created_at DESC`)
      .all(projectId, workspaceId)
      .map((row) => String(row.id));
  }
  listTasks(workspaceId: string): Task[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, prompt, created_at, updated_at, version FROM tasks WHERE workspace_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(workspaceId) as Array<{
      id: string;
      workspace_id: string;
      project_id: string;
      prompt: string;
      created_at: string;
      updated_at: string;
      version: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      prompt: row.prompt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      version: row.version,
    }));
  }

  listRuns(workspaceId: string): Run[] {
    const rows = this.db
      .prepare("SELECT * FROM runs WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as RunRow[];
    return rows.map(mapRunRow);
  }

  listApprovals(workspaceId: string): Approval[] {
    const rows = this.db
      .prepare("SELECT * FROM approvals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as ApprovalRow[];
    return rows.map(mapApprovalRow);
  }

  listCheckpoints(workspaceId: string): Checkpoint[] {
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, commit_sha, label, created_at FROM checkpoints WHERE workspace_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(workspaceId) as Array<{
      id: string;
      workspace_id: string;
      run_id: string;
      commit_sha: string;
      label: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      runId: row.run_id,
      commitSha: row.commit_sha,
      label: row.label,
      createdAt: row.created_at,
    }));
  }

  listArtifacts(workspaceId: string): Artifact[] {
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
