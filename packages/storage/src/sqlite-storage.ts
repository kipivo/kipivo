import { SearchStore, type SearchHit } from "./core/search-store.js";
import { RunStore } from "./core/run-store.js";
import {
  ProactiveStore,
  type GoalRecord,
  type GoalTaskRecord,
  type GoalProgressRecord,
  type RoutineRecord,
  type StoredMemoryEntryRecord,
} from "./assistant/proactive-store.js";
import { ReviewStore } from "./core/review-store.js";
import {
  ExecutionLedger,
  type CommandReceiptRecord,
  type OutboxRecord,
} from "./core/execution-ledger.js";
import { AssistantStore } from "./assistant/assistant.js";
import { BotMcpStore } from "./bot/bot-mcp.js";
import { BotAutomationStore } from "./bot/bot-automations.js";
import { BotKnowledgeStore } from "./bot/bot-knowledge.js";
import { BotStudioStore } from "./bot/bot-studio.js";
import { BotLibraryStore } from "./bot/bot-library.js";
import { BotJobStore } from "./bot/bot-jobs.js";
import { BotPlanStore } from "./bot/bot-plans.js";
import { BotStore } from "./bot/bot-store.js";
import fs from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import type {
  Approval,
  ApprovalStatus,
  Artifact,
  Checkpoint,
  Project,
  ProjectKind,
  PtySession,
  ReviewComment,
  Run,
  RunStatus,
  Task,
  Workspace,
} from "@kipivo/protocol/domain";
import { BASELINE_SCHEMA_HASH, BASELINE_SCHEMA_SQL, SCHEMA_EPOCH } from "./schema.js";

export interface SqliteStorageOptions {
  dbPath: string;
  resetOnSchemaMismatch?: boolean;
}

export type BotStorageSlice = Pick<
  SqliteStorage,
  | "bots"
  | "botMcp"
  | "botAutomations"
  | "botKnowledge"
  | "botJobs"
  | "botStudio"
  | "botLibrary"
  | "botPlans"
  | "getWorkspaceBot"
  | "runInTransaction"
>;

export type AssistantStorageSlice = Pick<
  SqliteStorage,
  | "assistant"
  | "bots"
  | "botLibrary"
  | "botJobs"
  | "listGoals"
  | "getGoal"
  | "listGoalTasks"
  | "listGoalProgress"
  | "runInTransaction"
>;

export type ProactiveStorageSlice = Pick<
  SqliteStorage,
  | "insertGoal"
  | "getGoal"
  | "listGoals"
  | "updateGoal"
  | "insertGoalTask"
  | "listGoalTasks"
  | "updateGoalTask"
  | "insertGoalProgress"
  | "listGoalProgress"
  | "insertRoutine"
  | "listRoutines"
  | "listDueRoutines"
  | "markRoutineTriggered"
  | "upsertMemoryEntry"
  | "listMemoryEntries"
  | "runInTransaction"
>;

export class SqliteStorage {
  readonly assistant: AssistantStore;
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
  readonly #search: SearchStore;
  readonly #runs: RunStore;
  readonly #proactive: ProactiveStore;
  readonly #reviews: ReviewStore;
  readonly #ledger: ExecutionLedger;
  readonly #dbPath: string;
  #db: DatabaseSync;
  #depth = 0;

  constructor(options: SqliteStorageOptions) {
    this.#dbPath = options.dbPath;
    if (options.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true, mode: 0o700 });
    }
    this.#db = this.#openAndInitialize(Boolean(options.resetOnSchemaMismatch));
    this.#search = new SearchStore(this.#db);
    this.#runs = new RunStore(this.#db, this.#search);
    this.#proactive = new ProactiveStore(this.#db);
    this.#reviews = new ReviewStore(this.#db, this.#search);
    this.#ledger = new ExecutionLedger(this.#db);
    this.assistant = new AssistantStore(this.#db);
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
    // A failed nested draft can be handled by its caller without committing half a job.
    const name = "nested_" + this.#depth;
    const nested = this.#depth > 0;
    this.#db.exec(nested ? "SAVEPOINT " + name : "BEGIN IMMEDIATE");
    this.#depth++;
    try {
      const result = fn();
      if (result instanceof Promise) throw new Error("SQLite transactions must be synchronous");
      this.#db.exec(nested ? "RELEASE " + name : "COMMIT");
      return result;
    } catch (error) {
      this.#db.exec(nested ? "ROLLBACK TO " + name + "; RELEASE " + name : "ROLLBACK");
      throw error;
    } finally {
      this.#depth--;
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

  insertTask(task: Task): void {
    return this.#runs.insertTask(task);
  }
  getTask(id: string): Task | null {
    return this.#runs.getTask(id);
  }
  insertRun(run: Run): void {
    return this.#runs.insertRun(run);
  }
  getRun(id: string): Run | null {
    return this.#runs.getRun(id);
  }
  getRunByExecutionId(executionId: string): Run | null {
    return this.#runs.getRunByExecutionId(executionId);
  }
  listRunsByStatuses(statuses: readonly RunStatus[]): Run[] {
    return this.#runs.listRunsByStatuses(statuses);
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
    return this.#runs.updateRunState(id, expectedVersion, patch);
  }
  insertApproval(approval: Approval): void {
    return this.#runs.insertApproval(approval);
  }
  getApproval(id: string): Approval | null {
    return this.#runs.getApproval(id);
  }
  resolveApproval(
    id: string,
    expectedVersion: number,
    status: ApprovalStatus,
    resolvedAt: string,
  ): Approval | null {
    return this.#runs.resolveApproval(id, expectedVersion, status, resolvedAt);
  }
  insertCheckpoint(checkpoint: Checkpoint): void {
    return this.#runs.insertCheckpoint(checkpoint);
  }
  getCheckpoint(id: string): Checkpoint | null {
    return this.#runs.getCheckpoint(id);
  }
  insertArtifact(artifact: Artifact): void {
    return this.#runs.insertArtifact(artifact);
  }
  insertPtySession(pty: PtySession): void {
    return this.#runs.insertPtySession(pty);
  }
  listActivePtyIds() {
    return this.#runs.listActivePtyIds();
  }
  hasWorkspaceEvent(workspaceId: string, eventId: string, entityId: string) {
    return this.#ledger.hasWorkspaceEvent(workspaceId, eventId, entityId);
  }
  getPtySession(id: string): PtySession | null {
    return this.#runs.getPtySession(id);
  }
  updatePtySession(id: string, patch: { cols?: number; rows?: number; active?: boolean }): void {
    return this.#runs.updatePtySession(id, patch);
  }
  getCommandReceipt(commandId: string): CommandReceiptRecord | null {
    return this.#ledger.getCommandReceipt(commandId);
  }
  hasDeviceNonce(deviceId: string, nonce: string): boolean {
    return this.#ledger.hasDeviceNonce(deviceId, nonce);
  }
  insertCommandReceipt(receipt: CommandReceiptRecord): void {
    return this.#ledger.insertCommandReceipt(receipt);
  }
  appendWorkspaceEvent(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent {
    return this.#ledger.appendWorkspaceEvent(event);
  }
  listWorkspaceEventsAfter(workspaceId: string, afterSeq: number, limit = 200): WorkspaceEvent[] {
    return this.#ledger.listWorkspaceEventsAfter(workspaceId, afterSeq, limit);
  }
  enqueueOutbox(dedupeKey: string, kind: string, payload: unknown, nowIso: string): void {
    return this.#ledger.enqueueOutbox(dedupeKey, kind, payload, nowIso);
  }
  listPendingOutbox(limit = 50): OutboxRecord[] {
    return this.#ledger.listPendingOutbox(limit);
  }
  confirmRunnerReceipts(keys: string[], at: string) {
    if (keys.length) this.runInTransaction(() => this.#ledger.confirmReceipts(keys, at));
  }
  listProjectTerminals(workspaceId: string, projectId: string) {
    return this.#runs.listProjectTerminals(workspaceId, projectId);
  }
  markOutboxStatus(id: number, status: OutboxRecord["status"], nowIso: string): void {
    return this.#ledger.markOutboxStatus(id, status, nowIso);
  }

  upsertSearchDocument(
    entityType: string,
    entityId: string,
    workspaceId: string,
    title: string,
    body: string,
  ) {
    this.#search.upsertSearchDocument(entityType, entityId, workspaceId, title, body);
  }

  searchWorkspace(workspaceId: string, query: string, limit = 20): SearchHit[] {
    return this.#search.searchWorkspace(workspaceId, query, limit);
  }

  // --- Workspace Export, Restore & Diagnostics Queries ---

  listTasks(workspaceId: string): Task[] {
    return this.#runs.listTasks(workspaceId);
  }
  listRuns(workspaceId: string): Run[] {
    return this.#runs.listRuns(workspaceId);
  }
  listApprovals(workspaceId: string): Approval[] {
    return this.#runs.listApprovals(workspaceId);
  }
  listCheckpoints(workspaceId: string): Checkpoint[] {
    return this.#runs.listCheckpoints(workspaceId);
  }
  listArtifacts(workspaceId: string): Artifact[] {
    return this.#runs.listArtifacts(workspaceId);
  }
  listAllWorkspaceEvents(workspaceId: string): WorkspaceEvent[] {
    return this.#ledger.listAllWorkspaceEvents(workspaceId);
  }
  insertWorkspaceEventRaw(event: WorkspaceEvent): void {
    return this.#ledger.insertWorkspaceEventRaw(event);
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

  insertGoal(goal: GoalRecord): void {
    return this.#proactive.insertGoal(goal);
  }
  getGoal(goalId: string): GoalRecord | null {
    return this.#proactive.getGoal(goalId);
  }
  listGoals(workspaceId: string): GoalRecord[] {
    return this.#proactive.listGoals(workspaceId);
  }
  updateGoal(goal: GoalRecord): void {
    return this.#proactive.updateGoal(goal);
  }
  insertGoalTask(task: GoalTaskRecord): void {
    return this.#proactive.insertGoalTask(task);
  }
  listGoalTasks(goalId: string): GoalTaskRecord[] {
    return this.#proactive.listGoalTasks(goalId);
  }
  updateGoalTask(task: GoalTaskRecord): void {
    return this.#proactive.updateGoalTask(task);
  }
  insertGoalProgress(entry: GoalProgressRecord): void {
    return this.#proactive.insertGoalProgress(entry);
  }
  listGoalProgress(goalId: string, limit = 50): GoalProgressRecord[] {
    return this.#proactive.listGoalProgress(goalId, limit);
  }
  insertRoutine(routine: RoutineRecord): void {
    return this.#proactive.insertRoutine(routine);
  }
  listRoutines(workspaceId: string): RoutineRecord[] {
    return this.#proactive.listRoutines(workspaceId);
  }
  listDueRoutines(nowIso: string): RoutineRecord[] {
    return this.#proactive.listDueRoutines(nowIso);
  }
  markRoutineTriggered(routineId: string, lastRunAt: string, nextRunAt: string): void {
    return this.#proactive.markRoutineTriggered(routineId, lastRunAt, nextRunAt);
  }
  upsertMemoryEntry(entry: StoredMemoryEntryRecord): void {
    return this.#proactive.upsertMemoryEntry(entry);
  }
  listMemoryEntries(workspaceId: string): StoredMemoryEntryRecord[] {
    return this.#proactive.listMemoryEntries(workspaceId);
  }
  insertReviewComment(comment: ReviewComment): void {
    return this.#reviews.insertReviewComment(comment);
  }
  getReviewComment(id: string): ReviewComment | null {
    return this.#reviews.getReviewComment(id);
  }
  listReviewComments(runId: string): ReviewComment[] {
    return this.#reviews.listReviewComments(runId);
  }
  resolveReviewComment(
    id: string,
    expectedVersion: number,
    resolvedAt: string,
  ): ReviewComment | null {
    return this.#reviews.resolveReviewComment(id, expectedVersion, resolvedAt);
  }
}
