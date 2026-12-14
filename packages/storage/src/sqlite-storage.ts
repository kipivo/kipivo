import { WorkspaceStore } from "./core/workspace-store.js";
import { ProjectStore } from "./core/project-store.js";
import { TaskStore } from "./core/task-store.js";
import { RunStore } from "./core/run-store.js";
import { ApprovalStore } from "./core/approval-store.js";
import { CheckpointStore } from "./core/checkpoint-store.js";
import { ArtifactStore } from "./core/artifact-store.js";
import { PtyStore } from "./core/pty-store.js";
import { ReviewStore } from "./core/review-store.js";
import { EventStore } from "./core/event-store.js";
import { OutboxStore } from "./core/outbox-store.js";
import { ReceiptStore } from "./core/receipt-store.js";
import { SearchStore } from "./core/search-store.js";
import { GoalStore } from "./assistant/goal-store.js";
import { RoutineStore } from "./assistant/routine-store.js";
import { MemoryStore } from "./assistant/memory-store.js";
import { DiagnosticStore } from "./core/diagnostic-store.js";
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
import { BASELINE_SCHEMA_HASH, BASELINE_SCHEMA_SQL, SCHEMA_EPOCH } from "./schema.js";

export interface SqliteStorageOptions {
  dbPath: string;
  resetOnSchemaMismatch?: boolean;
}

export class SqliteStorage {
  readonly workspaces: WorkspaceStore;
  readonly projects: ProjectStore;
  readonly tasks: TaskStore;
  readonly runs: RunStore;
  readonly approvals: ApprovalStore;
  readonly checkpoints: CheckpointStore;
  readonly artifacts: ArtifactStore;
  readonly ptys: PtyStore;
  readonly reviews: ReviewStore;
  readonly events: EventStore;
  readonly outbox: OutboxStore;
  readonly receipts: ReceiptStore;
  readonly search: SearchStore;
  readonly goals: GoalStore;
  readonly routines: RoutineStore;
  readonly memory: MemoryStore;
  readonly diagnostics: DiagnosticStore;
  readonly assistant: AssistantStore;
  readonly bots: BotStore;
  readonly botMcp: BotMcpStore;
  readonly botAutomations: BotAutomationStore;
  readonly botKnowledge: BotKnowledgeStore;
  readonly botJobs: BotJobStore;
  readonly botStudio: BotStudioStore;
  readonly botLibrary: BotLibraryStore;
  readonly botPlans: BotPlanStore;
  readonly #dbPath: string;
  readonly #db: DatabaseSync;
  #depth = 0;

  constructor(options: SqliteStorageOptions) {
    this.#dbPath = options.dbPath;
    if (options.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(options.dbPath), { recursive: true, mode: 0o700 });
    }
    this.#db = this.#openAndInitialize(Boolean(options.resetOnSchemaMismatch));
    this.search = new SearchStore(this.#db);
    this.workspaces = new WorkspaceStore(this.#db, this.search);
    this.projects = new ProjectStore(this.#db, this.search);
    this.tasks = new TaskStore(this.#db, this.search);
    this.runs = new RunStore(this.#db);
    this.approvals = new ApprovalStore(this.#db, this.search);
    this.checkpoints = new CheckpointStore(this.#db);
    this.artifacts = new ArtifactStore(this.#db);
    this.ptys = new PtyStore(this.#db);
    this.reviews = new ReviewStore(this.#db, this.search);
    this.events = new EventStore(this.#db);
    this.outbox = new OutboxStore(this.#db, (fn) => this.runInTransaction(fn));
    this.receipts = new ReceiptStore(this.#db);
    this.goals = new GoalStore(this.#db);
    this.routines = new RoutineStore(this.#db);
    this.memory = new MemoryStore(this.#db);
    this.diagnostics = new DiagnosticStore(this.#db);
    this.assistant = new AssistantStore(this.#db);
    this.bots = new BotStore(this.#db, (fn) => this.runInTransaction(fn));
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
      "INSERT INTO _meta (key, value) VALUES (:key, :value) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    upsertMeta.run({ key: "schema_epoch", value: SCHEMA_EPOCH });
    upsertMeta.run({ key: "schema_hash", value: BASELINE_SCHEMA_HASH });
    upsertMeta.run({ key: "updated_at", value: now });

    return db;
  }

  close(): void {
    this.#db.close();
  }

  async backupTo(destinationPath: string): Promise<number> {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true, mode: 0o700 });
    return await backup(this.#db, destinationPath);
  }

  runInTransaction<T>(fn: () => T, options?: { requireTopLevel: boolean }): T {
    if (options?.requireTopLevel && this.#depth > 0) {
      throw new Error("Filesystem publication requires a top-level transaction");
    }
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
}
