import { BotMcpStore } from "./bot-mcp.js";
import { BotAutomationStore } from "./bot-automations.js";
import { BotKnowledgeStore } from "./bot-knowledge.js";
import { BotStudioStore } from "./bot-studio.js";
import { BotLibraryStore } from "./bot-library.js";
import { BotJobStore } from "./bot-jobs.js";
import { BotPlanStore } from "./bot-plans.js";
import { BotStore } from "./bot-store.js";
import fs from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type { WorkspaceEntityType, WorkspaceEvent } from "@kipivo/protocol/client";
import type {
  Approval,
  ApprovalStatus,
  Artifact,
  Checkpoint,
  ExecutorMode,
  ModelSelectionMode,
  Project,
  ProjectKind,
  PtyOwner,
  PtySession,
  ReviewComment,
  ReviewCommentStatus,
  Run,
  RunStatus,
  Task,
  Workspace,
} from "@kipivo/protocol/domain";
import { BASELINE_SCHEMA_HASH, BASELINE_SCHEMA_SQL, SCHEMA_EPOCH } from "./schema.js";

export interface CommandReceiptRecord {
  commandId: string;
  workspaceId: string;
  deviceId: string;
  nonce: string;
  commandType: string;
  resultJson: string;
  createdAt: string;
}

export interface OutboxRecord {
  id: number;
  dedupeKey: string;
  kind: string;
  payloadJson: string;
  status: "pending" | "dispatched" | "acked" | "failed";
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface SearchHit {
  entityType: string;
  entityId: string;
  workspaceId: string;
  title: string;
  snippet: string;
}

export interface GoalRecord {
  goalId: string;
  workspaceId: string;
  title: string;
  kind: "outcome" | "ongoing";
  state: "active" | "paused" | "completed" | "archived";
  domain: string | null;
  description: string | null;
  rules: string[];
  doneWhen: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface GoalTaskRecord {
  taskId: string;
  workspaceId: string;
  goalId: string;
  worker: "human" | "agent";
  state: "open" | "in_progress" | "awaiting_confirmation" | "done" | "cancelled";
  title: string;
  description?: string;
  doneWhen: string[];
  blockedBy: string[];
  checkAt: string | null;
  dueAt: string | null;
  confirmationSummary?: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface GoalProgressRecord {
  progressId: string;
  workspaceId: string;
  goalId: string;
  recordedAt: string;
  summary: string;
  content?: string;
}

export interface RoutineRecord {
  routineId: string;
  workspaceId: string;
  goalId: string | null;
  name: string;
  intervalSeconds: number;
  prompt: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMemoryEntryRecord {
  id: string;
  workspaceId: string;
  key: string;
  value: string;
  sourceRef: string;
  recordedAt: string;
  conflict: boolean;
  conflictingValues: string[];
}

export interface SqliteStorageOptions {
  dbPath: string;
  resetOnSchemaMismatch?: boolean;
}

export class SqliteStorage {
  readonly bots: BotStore;
  readonly botMcp: BotMcpStore;
  readonly botAutomations: BotAutomationStore;
  readonly botKnowledge: BotKnowledgeStore;
  readonly botJobs: BotJobStore;
  readonly botStudio: BotStudioStore;
  readonly botLibrary: BotLibraryStore;
  readonly botPlans: BotPlanStore;
  getWorkspaceBot(workspaceId: string) {
    return this.bots.list(workspaceId)[0];
  }
  readonly #dbPath: string;
  #db: DatabaseSync;
  #inTx = false;

  constructor(options: SqliteStorageOptions) {
    this.#dbPath = options.dbPath;
    if (options.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true, mode: 0o700 });
    }
    this.#db = this.#openAndInitialize(Boolean(options.resetOnSchemaMismatch));
    this.bots = new BotStore(this.#db);
    this.botStudio = new BotStudioStore(this.#db);
    this.botLibrary = new BotLibraryStore(this.#db);
    this.botMcp = new BotMcpStore(this.#db);
    this.botAutomations = new BotAutomationStore(this.#db);
    this.botKnowledge = new BotKnowledgeStore(this.#db);
    this.botJobs = new BotJobStore(this.#db);
    this.botPlans = new BotPlanStore(this.#db);
  }

  #openAndInitialize(resetOnMismatch: boolean): DatabaseSync {
    const db = new DatabaseSync(this.#dbPath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");

    const hasMeta = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_meta'")
      .get();

    if (hasMeta) {
      const row = db.prepare("SELECT value FROM _meta WHERE key = 'schema_hash'").get() as
        | { value: string }
        | undefined;
      if (row && row.value !== BASELINE_SCHEMA_HASH) {
        if (!resetOnMismatch) {
          db.close();
          throw new Error(
            `Canary schema hash mismatch (db=${row.value}, expected=${BASELINE_SCHEMA_HASH}). Reset dev DB or enable resetOnSchemaMismatch.`,
          );
        }
        db.close();
        if (this.#dbPath !== ":memory:") {
          fs.rmSync(this.#dbPath, { force: true });
          fs.rmSync(`${this.#dbPath}-wal`, { force: true });
          fs.rmSync(`${this.#dbPath}-shm`, { force: true });
        }
        return this.#openAndInitialize(false);
      }
    }

    db.exec(BASELINE_SCHEMA_SQL);
    const now = new Date().toISOString();
    const upsertMeta = db.prepare(
      "INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    upsertMeta.run("schema_epoch", SCHEMA_EPOCH);
    upsertMeta.run("schema_hash", BASELINE_SCHEMA_HASH);
    upsertMeta.run("updated_at", now);

    return db;
  }

  close(): void {
    this.#db.close();
  }

  async backupTo(destinationPath: string): Promise<number> {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true, mode: 0o700 });
    return await backup(this.#db, destinationPath);
  }

  runInTransaction<T>(fn: () => T): T {
    if (this.#inTx) {
      return fn();
    }
    this.#inTx = true;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    } finally {
      this.#inTx = false;
    }
  }

  // --- Workspaces & Projects ---

  insertWorkspace(ws: Workspace): void {
    this.#db
      .prepare(
        "INSERT INTO workspaces (id, name, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?)",
      )
      .run(ws.id, ws.name, ws.createdAt, ws.updatedAt, ws.version);
    this.upsertSearchDocument("workspace", ws.id, ws.id, ws.name, ws.name);
  }

  getWorkspace(id: string): Workspace | null {
    const row = this.#db
      .prepare("SELECT id, name, created_at, updated_at, version FROM workspaces WHERE id = ?")
      .get(id) as
      | { id: string; name: string; created_at: string; updated_at: string; version: number }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      version: row.version,
    };
  }

  listWorkspaces(includeBots = true): Workspace[] {
    const rows = this.#db
      .prepare(
        "SELECT id, name, created_at, updated_at, version FROM workspaces WHERE ? OR NOT EXISTS(SELECT 1 FROM bots WHERE workspace_id=workspaces.id) ORDER BY created_at ASC",
      )
      .all(Number(includeBots)) as Array<{
      id: string;
      name: string;
      created_at: string;
      updated_at: string;
      version: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      version: row.version,
    }));
  }

  insertProject(project: Project): void {
    this.#db
      .prepare(
        "INSERT INTO projects (id, workspace_id, name, kind, root_path, default_branch, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        project.id,
        project.workspaceId,
        project.name,
        project.kind,
        project.rootPath,
        project.defaultBranch ?? null,
        project.createdAt,
        project.updatedAt,
        project.version,
      );
    this.upsertSearchDocument(
      "project",
      project.id,
      project.workspaceId,
      project.name,
      `${project.kind} ${project.rootPath}`,
    );
  }

  getProject(id: string): Project | null {
    const row = this.#db
      .prepare(
        "SELECT id, workspace_id, name, kind, root_path, default_branch, created_at, updated_at, version FROM projects WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          workspace_id: string;
          name: string;
          kind: ProjectKind;
          root_path: string;
          default_branch: string | null;
          created_at: string;
          updated_at: string;
          version: number;
        }
      | undefined;
    if (!row) return null;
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

  listProjects(workspaceId: string): Project[] {
    const rows = this.#db
      .prepare(
        "SELECT id, workspace_id, name, kind, root_path, default_branch, created_at, updated_at, version FROM projects WHERE workspace_id = ? ORDER BY created_at ASC",
      )
      .all(workspaceId) as Array<{
      id: string;
      workspace_id: string;
      name: string;
      kind: ProjectKind;
      root_path: string;
      default_branch: string | null;
      created_at: string;
      updated_at: string;
      version: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      kind: row.kind,
      rootPath: row.root_path,
      ...(row.default_branch ? { defaultBranch: row.default_branch } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      version: row.version,
    }));
  }

  // --- Tasks & Runs ---

  insertTask(task: Task): void {
    this.#db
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
    this.upsertSearchDocument("task", task.id, task.workspaceId, task.id, task.prompt);
  }

  getTask(id: string): Task | null {
    const row = this.#db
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
    this.#db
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
    const row = this.#db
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
    const row = this.#db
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
    const rows = this.#db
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
    const result = this.#db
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
    this.#db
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
    this.upsertSearchDocument(
      "approval",
      approval.id,
      approval.workspaceId,
      approval.actionKind,
      approval.summary,
    );
  }

  getApproval(id: string): Approval | null {
    const row = this.#db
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
    const result = this.#db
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
    this.#db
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
    const row = this.#db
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
    this.#db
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
    this.#db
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

  getPtySession(id: string): PtySession | null {
    const row = this.#db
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
    this.#db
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

  // --- Idempotency Receipts, Workspace Events & Outbox ---

  getCommandReceipt(commandId: string): CommandReceiptRecord | null {
    const row = this.#db
      .prepare(
        "SELECT command_id, workspace_id, device_id, nonce, command_type, result_json, created_at FROM command_receipts WHERE command_id = ?",
      )
      .get(commandId) as
      | {
          command_id: string;
          workspace_id: string;
          device_id: string;
          nonce: string;
          command_type: string;
          result_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      commandId: row.command_id,
      workspaceId: row.workspace_id,
      deviceId: row.device_id,
      nonce: row.nonce,
      commandType: row.command_type,
      resultJson: row.result_json,
      createdAt: row.created_at,
    };
  }

  hasDeviceNonce(deviceId: string, nonce: string): boolean {
    const row = this.#db
      .prepare("SELECT 1 FROM command_receipts WHERE device_id = ? AND nonce = ?")
      .get(deviceId, nonce);
    return row !== undefined;
  }

  insertCommandReceipt(receipt: CommandReceiptRecord): void {
    this.#db
      .prepare(
        "INSERT INTO command_receipts (command_id, workspace_id, device_id, nonce, command_type, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        receipt.commandId,
        receipt.workspaceId,
        receipt.deviceId,
        receipt.nonce,
        receipt.commandType,
        receipt.resultJson,
        receipt.createdAt,
      );
  }

  appendWorkspaceEvent(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent {
    this.#db
      .prepare(
        `INSERT INTO workspace_seq_counters (workspace_id, last_seq) VALUES (?, 1)
         ON CONFLICT(workspace_id) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(event.workspaceId);

    const counter = this.#db
      .prepare("SELECT last_seq FROM workspace_seq_counters WHERE workspace_id = ?")
      .get(event.workspaceId) as { last_seq: number };

    const workspaceSeq = counter.last_seq;
    this.#db
      .prepare(
        `INSERT INTO workspace_events (
          event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.eventId,
        event.workspaceId,
        workspaceSeq,
        event.at,
        event.entityType,
        event.entityId,
        event.kind,
        event.version,
        JSON.stringify(event.payload),
      );

    return { ...event, workspaceSeq };
  }

  listWorkspaceEventsAfter(workspaceId: string, afterSeq: number, limit = 200): WorkspaceEvent[] {
    const rows = this.#db
      .prepare(
        `SELECT event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
         FROM workspace_events
         WHERE workspace_id = ? AND workspace_seq > ?
         ORDER BY workspace_seq ASC
         LIMIT ?`,
      )
      .all(workspaceId, afterSeq, limit) as Array<{
      event_id: string;
      workspace_id: string;
      workspace_seq: number;
      at: string;
      entity_type: WorkspaceEntityType;
      entity_id: string;
      kind: string;
      version: number;
      payload_json: string;
    }>;

    return rows.map((row) => ({
      eventId: row.event_id,
      workspaceId: row.workspace_id,
      workspaceSeq: row.workspace_seq,
      at: row.at,
      entityType: row.entity_type,
      entityId: row.entity_id,
      kind: row.kind,
      version: row.version,
      payload: JSON.parse(row.payload_json) as unknown,
    }));
  }

  enqueueOutbox(dedupeKey: string, kind: string, payload: unknown, nowIso: string): void {
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO outbox (dedupe_key, kind, payload_json, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
      )
      .run(dedupeKey, kind, JSON.stringify(payload), nowIso, nowIso);
  }

  listPendingOutbox(limit = 50): OutboxRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT id, dedupe_key, kind, payload_json, status, attempts, created_at, updated_at
         FROM outbox
         WHERE status = 'pending'
         ORDER BY id ASC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      dedupe_key: string;
      kind: string;
      payload_json: string;
      status: OutboxRecord["status"];
      attempts: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      dedupeKey: row.dedupe_key,
      kind: row.kind,
      payloadJson: row.payload_json,
      status: row.status,
      attempts: row.attempts,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  markOutboxStatus(id: number, status: OutboxRecord["status"], nowIso: string): void {
    this.#db
      .prepare("UPDATE outbox SET status = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?")
      .run(status, nowIso, id);
  }

  // --- Offline FTS5 Search ---

  upsertSearchDocument(
    entityType: string,
    entityId: string,
    workspaceId: string,
    title: string,
    body: string,
  ): void {
    this.#db
      .prepare("DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?")
      .run(entityType, entityId);
    this.#db
      .prepare(
        "INSERT INTO search_fts (entity_type, entity_id, workspace_id, title, body) VALUES (?, ?, ?, ?, ?)",
      )
      .run(entityType, entityId, workspaceId, title, body);
  }

  searchWorkspace(workspaceId: string, query: string, limit = 20): SearchHit[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const safeQuery = trimmed
      .split(/\s+/)
      .map((term) => `"${term.replaceAll('"', '""')}"`)
      .join(" ");

    const rows = this.#db
      .prepare(
        `SELECT entity_type, entity_id, workspace_id, title,
                snippet(search_fts, 4, '[', ']', '...', 16) AS snippet
         FROM search_fts
         WHERE workspace_id = ? AND search_fts MATCH ?
         LIMIT ?`,
      )
      .all(workspaceId, safeQuery, limit) as Array<{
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

  // --- Workspace Export, Restore & Diagnostics Queries ---

  listTasks(workspaceId: string): Task[] {
    const rows = this.#db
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
    const rows = this.#db
      .prepare("SELECT * FROM runs WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as RunRow[];
    return rows.map(mapRunRow);
  }

  listApprovals(workspaceId: string): Approval[] {
    const rows = this.#db
      .prepare("SELECT * FROM approvals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as ApprovalRow[];
    return rows.map(mapApprovalRow);
  }

  listCheckpoints(workspaceId: string): Checkpoint[] {
    const rows = this.#db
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
    const rows = this.#db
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

  listAllWorkspaceEvents(workspaceId: string): WorkspaceEvent[] {
    const rows = this.#db
      .prepare(
        `SELECT event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
         FROM workspace_events
         WHERE workspace_id = ?
         ORDER BY workspace_seq ASC`,
      )
      .all(workspaceId) as Array<{
      event_id: string;
      workspace_id: string;
      workspace_seq: number;
      at: string;
      entity_type: WorkspaceEntityType;
      entity_id: string;
      kind: string;
      version: number;
      payload_json: string;
    }>;

    return rows.map((row) => ({
      eventId: row.event_id,
      workspaceId: row.workspace_id,
      workspaceSeq: row.workspace_seq,
      at: row.at,
      entityType: row.entity_type,
      entityId: row.entity_id,
      kind: row.kind,
      version: row.version,
      payload: JSON.parse(row.payload_json) as unknown,
    }));
  }

  insertWorkspaceEventRaw(event: WorkspaceEvent): void {
    this.#db
      .prepare(
        `INSERT INTO workspace_events (
          event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.eventId,
        event.workspaceId,
        event.workspaceSeq,
        event.at,
        event.entityType,
        event.entityId,
        event.kind,
        event.version,
        JSON.stringify(event.payload),
      );

    this.#db
      .prepare(
        `INSERT INTO workspace_seq_counters (workspace_id, last_seq) VALUES (?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`,
      )
      .run(event.workspaceId, event.workspaceSeq);
  }

  getDiagnosticStats(): {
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
      const row = this.#db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
        count: number;
      };
      tableCounts[table] = row.count;
    }

    const outboxRows = this.#db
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

  // --- Phase 6: Proactive Harness (Goals, Goal Tasks, Progress, Routines, Memory) ---

  insertGoal(goal: GoalRecord): void {
    this.#db
      .prepare(
        `INSERT INTO goals (
          id, workspace_id, title, kind, state, domain, description, rules_json, done_when_json, created_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        goal.goalId,
        goal.workspaceId,
        goal.title,
        goal.kind,
        goal.state,
        goal.domain,
        goal.description,
        JSON.stringify(goal.rules),
        JSON.stringify(goal.doneWhen),
        goal.createdAt,
        goal.updatedAt,
        goal.revision,
      );
  }

  getGoal(goalId: string): GoalRecord | null {
    const row = this.#db.prepare("SELECT * FROM goals WHERE id = ?").get(goalId) as
      | GoalRow
      | undefined;
    return row ? mapGoalRow(row) : null;
  }

  listGoals(workspaceId: string): GoalRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM goals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as GoalRow[];
    return rows.map(mapGoalRow);
  }

  updateGoal(goal: GoalRecord): void {
    this.#db
      .prepare(
        `UPDATE goals
         SET title = ?, kind = ?, state = ?, domain = ?, description = ?,
             rules_json = ?, done_when_json = ?, updated_at = ?, revision = ?
         WHERE id = ?`,
      )
      .run(
        goal.title,
        goal.kind,
        goal.state,
        goal.domain,
        goal.description,
        JSON.stringify(goal.rules),
        JSON.stringify(goal.doneWhen),
        goal.updatedAt,
        goal.revision,
        goal.goalId,
      );
  }

  insertGoalTask(task: GoalTaskRecord): void {
    this.#db
      .prepare(
        `INSERT INTO goal_tasks (
          id, workspace_id, goal_id, worker, state, title, description, done_when_json,
          blocked_by_json, check_at, due_at, confirmation_summary, created_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task.taskId,
        task.workspaceId,
        task.goalId,
        task.worker,
        task.state,
        task.title,
        task.description ?? null,
        JSON.stringify(task.doneWhen),
        JSON.stringify(task.blockedBy),
        task.checkAt,
        task.dueAt,
        task.confirmationSummary ?? null,
        task.createdAt,
        task.updatedAt,
        task.revision,
      );
  }

  listGoalTasks(goalId: string): GoalTaskRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM goal_tasks WHERE goal_id = ? ORDER BY created_at ASC, id ASC")
      .all(goalId) as unknown as GoalTaskRow[];
    return rows.map(mapGoalTaskRow);
  }

  updateGoalTask(task: GoalTaskRecord): void {
    this.#db
      .prepare(
        `UPDATE goal_tasks
         SET worker = ?, state = ?, title = ?, description = ?, done_when_json = ?,
             blocked_by_json = ?, check_at = ?, due_at = ?, confirmation_summary = ?,
             updated_at = ?, revision = ?
         WHERE id = ?`,
      )
      .run(
        task.worker,
        task.state,
        task.title,
        task.description ?? null,
        JSON.stringify(task.doneWhen),
        JSON.stringify(task.blockedBy),
        task.checkAt,
        task.dueAt,
        task.confirmationSummary ?? null,
        task.updatedAt,
        task.revision,
        task.taskId,
      );
  }

  insertGoalProgress(entry: GoalProgressRecord): void {
    this.#db
      .prepare(
        `INSERT INTO goal_progress (id, workspace_id, goal_id, recorded_at, summary, content)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.progressId,
        entry.workspaceId,
        entry.goalId,
        entry.recordedAt,
        entry.summary,
        entry.content ?? null,
      );
  }

  listGoalProgress(goalId: string, limit = 50): GoalProgressRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT id, workspace_id, goal_id, recorded_at, summary, content
         FROM goal_progress
         WHERE goal_id = ?
         ORDER BY recorded_at ASC, id ASC
         LIMIT ?`,
      )
      .all(goalId, limit) as Array<{
      id: string;
      workspace_id: string;
      goal_id: string;
      recorded_at: string;
      summary: string;
      content: string | null;
    }>;
    return rows.map((row) => ({
      progressId: row.id,
      workspaceId: row.workspace_id,
      goalId: row.goal_id,
      recordedAt: row.recorded_at,
      summary: row.summary,
      ...(row.content ? { content: row.content } : {}),
    }));
  }

  insertRoutine(routine: RoutineRecord): void {
    this.#db
      .prepare(
        `INSERT INTO routines (
          id, workspace_id, goal_id, name, interval_seconds, prompt, enabled,
          last_run_at, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        routine.routineId,
        routine.workspaceId,
        routine.goalId,
        routine.name,
        routine.intervalSeconds,
        routine.prompt,
        routine.enabled ? 1 : 0,
        routine.lastRunAt,
        routine.nextRunAt,
        routine.createdAt,
        routine.updatedAt,
      );
  }

  listRoutines(workspaceId: string): RoutineRecord[] {
    const rows = this.#db
      .prepare("SELECT * FROM routines WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as RoutineRow[];
    return rows.map(mapRoutineRow);
  }

  listDueRoutines(nowIso: string): RoutineRecord[] {
    const rows = this.#db
      .prepare(
        "SELECT * FROM routines WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC",
      )
      .all(nowIso) as unknown as RoutineRow[];
    return rows.map(mapRoutineRow);
  }

  markRoutineTriggered(routineId: string, lastRunAt: string, nextRunAt: string): void {
    this.#db
      .prepare("UPDATE routines SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?")
      .run(lastRunAt, nextRunAt, lastRunAt, routineId);
  }

  upsertMemoryEntry(entry: StoredMemoryEntryRecord): void {
    this.#db
      .prepare(
        `INSERT INTO memory_entries (
          id, workspace_id, mem_key, value, source_ref, recorded_at, conflict, conflicting_values_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, mem_key) DO UPDATE SET
          value = excluded.value,
          source_ref = excluded.source_ref,
          recorded_at = excluded.recorded_at,
          conflict = excluded.conflict,
          conflicting_values_json = excluded.conflicting_values_json`,
      )
      .run(
        entry.id,
        entry.workspaceId,
        entry.key,
        entry.value,
        entry.sourceRef,
        entry.recordedAt,
        entry.conflict ? 1 : 0,
        JSON.stringify(entry.conflictingValues),
      );
  }

  listMemoryEntries(workspaceId: string): StoredMemoryEntryRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT id, workspace_id, mem_key, value, source_ref, recorded_at, conflict, conflicting_values_json
         FROM memory_entries
         WHERE workspace_id = ?
         ORDER BY recorded_at ASC, mem_key ASC`,
      )
      .all(workspaceId) as Array<{
      id: string;
      workspace_id: string;
      mem_key: string;
      value: string;
      source_ref: string;
      recorded_at: string;
      conflict: number;
      conflicting_values_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      key: row.mem_key,
      value: row.value,
      sourceRef: row.source_ref,
      recordedAt: row.recorded_at,
      conflict: row.conflict === 1,
      conflictingValues: JSON.parse(row.conflicting_values_json) as string[],
    }));
  }

  // --- Line-Level Diff Review Comments ---

  insertReviewComment(comment: ReviewComment): void {
    this.#db
      .prepare(
        `INSERT INTO review_comments (
          id, workspace_id, run_id, file, line_start, line_end, hunk_hash, body, status,
          author_device_id, created_at, resolved_at, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        comment.id,
        comment.workspaceId,
        comment.runId,
        comment.file,
        comment.lineStart,
        comment.lineEnd,
        comment.hunkHash,
        comment.body,
        comment.status,
        comment.authorDeviceId,
        comment.createdAt,
        comment.resolvedAt ?? null,
        comment.version,
      );
    this.upsertSearchDocument(
      "review_comment",
      comment.id,
      comment.workspaceId,
      `${comment.file}:${comment.lineStart}-${comment.lineEnd}`,
      comment.body,
    );
  }

  getReviewComment(id: string): ReviewComment | null {
    const row = this.#db.prepare("SELECT * FROM review_comments WHERE id = ?").get(id) as
      | ReviewCommentRow
      | undefined;
    return row ? mapReviewCommentRow(row) : null;
  }

  listReviewComments(runId: string): ReviewComment[] {
    const rows = this.#db
      .prepare("SELECT * FROM review_comments WHERE run_id = ? ORDER BY created_at ASC, id ASC")
      .all(runId) as unknown as ReviewCommentRow[];
    return rows.map(mapReviewCommentRow);
  }

  resolveReviewComment(
    id: string,
    expectedVersion: number,
    resolvedAt: string,
  ): ReviewComment | null {
    const result = this.#db
      .prepare(
        `UPDATE review_comments
         SET status = 'resolved', resolved_at = ?, version = version + 1
         WHERE id = ? AND version = ? AND status = 'open'`,
      )
      .run(resolvedAt, id, expectedVersion);
    if (result.changes === 0) return null;
    return this.getReviewComment(id);
  }
}

interface ReviewCommentRow {
  id: string;
  workspace_id: string;
  run_id: string;
  file: string;
  line_start: number;
  line_end: number;
  hunk_hash: string;
  body: string;
  status: ReviewCommentStatus;
  author_device_id: string;
  created_at: string;
  resolved_at: string | null;
  version: number;
}

function mapReviewCommentRow(row: ReviewCommentRow): ReviewComment {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    file: row.file,
    lineStart: row.line_start,
    lineEnd: row.line_end,
    hunkHash: row.hunk_hash,
    body: row.body,
    status: row.status,
    authorDeviceId: row.author_device_id,
    createdAt: row.created_at,
    ...(row.resolved_at ? { resolvedAt: row.resolved_at } : {}),
    version: row.version,
  };
}

interface GoalRow {
  id: string;
  workspace_id: string;
  title: string;
  kind: "outcome" | "ongoing";
  state: "active" | "paused" | "completed" | "archived";
  domain: string | null;
  description: string | null;
  rules_json: string;
  done_when_json: string;
  created_at: string;
  updated_at: string;
  revision: number;
}

function mapGoalRow(row: GoalRow): GoalRecord {
  return {
    goalId: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    kind: row.kind,
    state: row.state,
    domain: row.domain,
    description: row.description,
    rules: JSON.parse(row.rules_json) as string[],
    doneWhen: JSON.parse(row.done_when_json) as string[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
  };
}

interface GoalTaskRow {
  id: string;
  workspace_id: string;
  goal_id: string;
  worker: "human" | "agent";
  state: "open" | "in_progress" | "awaiting_confirmation" | "done" | "cancelled";
  title: string;
  description: string | null;
  done_when_json: string;
  blocked_by_json: string;
  check_at: string | null;
  due_at: string | null;
  confirmation_summary: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

function mapGoalTaskRow(row: GoalTaskRow): GoalTaskRecord {
  return {
    taskId: row.id,
    workspaceId: row.workspace_id,
    goalId: row.goal_id,
    worker: row.worker,
    state: row.state,
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    doneWhen: JSON.parse(row.done_when_json) as string[],
    blockedBy: JSON.parse(row.blocked_by_json) as string[],
    checkAt: row.check_at,
    dueAt: row.due_at,
    confirmationSummary: row.confirmation_summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
  };
}

interface RoutineRow {
  id: string;
  workspace_id: string;
  goal_id: string | null;
  name: string;
  interval_seconds: number;
  prompt: string;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string;
  created_at: string;
  updated_at: string;
}

function mapRoutineRow(row: RoutineRow): RoutineRecord {
  return {
    routineId: row.id,
    workspaceId: row.workspace_id,
    goalId: row.goal_id,
    name: row.name,
    intervalSeconds: row.interval_seconds,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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
