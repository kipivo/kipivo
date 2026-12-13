import { WorkspaceIdRemapper } from "./core/workspace-id-remapper.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BotMemorySchema,
  botMemoryKey,
  BotThreadSchema,
  type BotMemory,
  type BotThread,
  BotPlanSchema,
  type BotPlan,
  BotSchema,
  BotTurnSchema,
  type Bot,
  type BotTurn,
} from "@kipivo/protocol/domain";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import type {
  Approval,
  Artifact,
  Checkpoint,
  Project,
  Run,
  RunStatus,
  Task,
  Workspace,
} from "@kipivo/protocol/domain";
import type { LocalFsStorage } from "./core/fs-storage.js";
import { BASELINE_SCHEMA_HASH, SCHEMA_EPOCH } from "./schema.js";
import { BotAutomationStore } from "./bot/bot-automations.js";
import { BotJobStore } from "./bot/bot-jobs.js";
import { BotPlanStore } from "./bot/bot-plans.js";
import type { SqliteStorage } from "./sqlite-storage.js";

export const WORKSPACE_EXPORT_FORMAT_VERSION = 6 as const;
export const BACKUP_MANIFEST_FORMAT_VERSION = 1 as const;
export const DIAGNOSTIC_BUNDLE_FORMAT_VERSION = 1 as const;

const NON_TERMINAL_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  "queued",
  "dispatching",
  "running",
  "awaiting_approval",
  "cancelling",
]);

export interface OnlineBackupManifest {
  formatVersion: typeof BACKUP_MANIFEST_FORMAT_VERSION;
  createdAt: string;
  hostId: string;
  schemaEpoch: string;
  schemaHash: string;
  backupFileName: string;
  pagesCopied: number;
  dbByteSize: number;
  dbSha256: string;
}

export interface OnlineBackupResult {
  backupPath: string;
  manifestPath: string;
  manifest: OnlineBackupManifest;
}

export interface BackupVerificationResult {
  ok: boolean;
  integrityCheck: string;
  schemaEpoch: string | null;
  schemaHash: string | null;
  compatibleWithCurrentSchema: boolean;
  reason?: string;
}

export interface ExportedArtifactBlob {
  sha256: string;
  byteSize: number;
  dataBase64: string;
}

export interface WorkspaceExportBundle {
  formatVersion: typeof WORKSPACE_EXPORT_FORMAT_VERSION;
  exportedAt: string;
  sourceHostId: string;
  schemaEpoch: string;
  schemaHash: string;
  workspace: Workspace;
  projects: Project[];
  bots: Bot[];
  botTurns: BotTurn[];
  botThreads: BotThread[];
  botMemories: BotMemory[];
  botMemoryDecisions: { turnId: string; accepted: boolean }[];
  botPlans: BotPlan[];
  tasks: Task[];
  runs: Run[];
  approvals: Approval[];
  checkpoints: Checkpoint[];
  artifacts: Artifact[];
  events: WorkspaceEvent[];
  transcripts: Record<string, Record<string, unknown>[]>;
  artifactBlobs: ExportedArtifactBlob[];
}

export interface WorkspaceExportCounts {
  bots: number;
  botTurns: number;
  botThreads: number;
  botMemories: number;
  botMemoryDecisions: number;
  botPlans: number;
  projects: number;
  tasks: number;
  runs: number;
  approvals: number;
  checkpoints: number;
  artifacts: number;
  events: number;
  transcripts: number;
  artifactBlobs: number;
}

export interface ImportWorkspaceOptions {
  targetHostId: string;
  /** Map from projectId or original project rootPath -> new local rootPath on target machine. */
  projectPathMap?: Record<string, string>;
  /** Override workspaceId if importing into a DB that already contains the source workspaceId. */
  targetWorkspaceId?: string;
  nowIso?: () => string;
}

export interface ImportWorkspaceResult {
  workspaceId: string;
  sourceHostId: string;
  targetHostId: string;
  downgradedRunIds: string[];
  expiredApprovalIds: string[];
  remappedProjectIds: string[];
  unmappedProjectIds: string[];
  counts: WorkspaceExportCounts;
}

export interface DiagnosticEventEntry {
  eventId: string;
  workspaceSeq: number;
  at: string;
  entityType: string;
  entityId: string;
  kind: string;
  version: number;
  payloadSummary: Record<string, unknown>;
}

export interface DiagnosticWorkspaceSummary {
  workspaceId: string;
  name: string;
  projectCount: number;
  taskCount: number;
  runStatusCounts: Record<string, number>;
  recentEvents: DiagnosticEventEntry[];
}

export interface RedactedDiagnosticBundle {
  formatVersion: typeof DIAGNOSTIC_BUNDLE_FORMAT_VERSION;
  generatedAt: string;
  hostId: string;
  runtime: {
    nodeVersion: string;
    platform: NodeJS.Platform;
    arch: string;
  };
  schema: {
    epoch: string;
    hash: string;
  };
  tableCounts: Record<string, number>;
  outboxByStatus: Record<string, number>;
  workspaces: DiagnosticWorkspaceSummary[];
  redactionCount: number;
}

// --- 1. Online Consistent SQLite Backup & Verification ---

export async function createOnlineBackup(
  storage: SqliteStorage,
  options: {
    outputDir: string;
    hostId: string;
    nowIso?: () => string;
  },
): Promise<OnlineBackupResult> {
  const createdAt = (options.nowIso ?? (() => new Date().toISOString()))();
  const stamp = createdAt.replaceAll(":", "-").replaceAll(".", "-");
  const snapshotDir = path.join(options.outputDir, `backup-${stamp}`);
  fs.mkdirSync(options.outputDir, { recursive: true, mode: 0o700 });
  // A second backup in the same millisecond must never replace the first.
  fs.mkdirSync(snapshotDir, { mode: 0o700 });

  const backupFileName = "core.db";
  const backupPath = path.join(snapshotDir, backupFileName);
  const pagesCopied = await storage.backupTo(backupPath);
  fs.chmodSync(backupPath, 0o600);

  // A copied database may start on another machine while the source is still active.
  const snapshot = new DatabaseSync(backupPath);
  try {
    const plans = new BotPlanStore(snapshot);
    snapshot.exec("BEGIN IMMEDIATE");
    new BotJobStore(snapshot).pauseAll();
    new BotAutomationStore(snapshot).pauseAll();
    // A backup carries no authority to contact a model or reuse a machine-local CLI session.
    snapshot.exec(`
      UPDATE bot_assistant SET body=json_set(body,'$.enabled',json('false'),'$.version',json_extract(body,'$.version')+1) WHERE kind='workflow';
      DELETE FROM bot_assistant WHERE kind IN ('policy','executor','session','notice','compact','probe');
      UPDATE bot_assistant SET body=json_set(body,'$.read',json('true'),'$.delivery','suppressed') WHERE kind='event';
    `);
    // Derived, machine-local indexes are rebuilt only on request.
    const indexed = snapshot.prepare("SELECT 1 FROM bot_knowledge LIMIT 1").get();
    snapshot.exec(
      "DELETE FROM bot_knowledge_chunks; DELETE FROM bot_knowledge; INSERT INTO bot_knowledge_fts(bot_knowledge_fts) VALUES('delete-all');",
    );
    for (const row of snapshot.prepare("SELECT DISTINCT workspace_id FROM bot_plans").all()) {
      plans.pauseWorkspace(String(row.workspace_id));
    }
    snapshot.exec("COMMIT");
    if (indexed) snapshot.exec("VACUUM");
    snapshot.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    snapshot.close();
  }

  const dbBytes = fs.readFileSync(backupPath);
  const dbSha256 = createHash("sha256").update(dbBytes).digest("hex");

  const manifest: OnlineBackupManifest = {
    formatVersion: BACKUP_MANIFEST_FORMAT_VERSION,
    createdAt,
    hostId: options.hostId,
    schemaEpoch: SCHEMA_EPOCH,
    schemaHash: BASELINE_SCHEMA_HASH,
    backupFileName,
    pagesCopied,
    dbByteSize: dbBytes.byteLength,
    dbSha256,
  };

  const manifestPath = path.join(snapshotDir, "backup-manifest.json");
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });

  return { backupPath, manifestPath, manifest };
}

export function verifyBackupSnapshot(backupDbPath: string): BackupVerificationResult {
  if (!fs.existsSync(backupDbPath)) {
    return {
      ok: false,
      integrityCheck: "missing",
      schemaEpoch: null,
      schemaHash: null,
      compatibleWithCurrentSchema: false,
      reason: `Backup database not found at ${backupDbPath}`,
    };
  }

  let db: DatabaseSync | null = null;
  try {
    const manifestPath = path.join(path.dirname(backupDbPath), "backup-manifest.json");
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as OnlineBackupManifest;
      const stat = fs.lstatSync(backupDbPath);
      if (
        !stat.isFile() ||
        manifest.formatVersion !== BACKUP_MANIFEST_FORMAT_VERSION ||
        manifest.backupFileName !== path.basename(backupDbPath) ||
        manifest.dbByteSize !== stat.size ||
        manifest.dbSha256 !==
          createHash("sha256").update(fs.readFileSync(backupDbPath)).digest("hex")
      )
        throw Error("Snapshot does not match backup manifest");
    }
    db = new DatabaseSync(backupDbPath, { readOnly: true });
    const integrityRow = db.prepare("PRAGMA integrity_check;").get() as
      | { integrity_check: string }
      | undefined;
    const integrityCheck = integrityRow?.integrity_check ?? "unknown";
    if (integrityCheck !== "ok") {
      return {
        ok: false,
        integrityCheck,
        schemaEpoch: null,
        schemaHash: null,
        compatibleWithCurrentSchema: false,
        reason: `SQLite integrity_check failed: ${integrityCheck}`,
      };
    }

    const epochRow = db.prepare("SELECT value FROM _meta WHERE key = 'schema_epoch'").get() as
      | { value: string }
      | undefined;
    const hashRow = db.prepare("SELECT value FROM _meta WHERE key = 'schema_hash'").get() as
      | { value: string }
      | undefined;
    const schemaEpoch = epochRow?.value ?? null;
    const schemaHash = hashRow?.value ?? null;
    const compatibleWithCurrentSchema =
      schemaEpoch === SCHEMA_EPOCH && schemaHash === BASELINE_SCHEMA_HASH;

    return {
      ok: compatibleWithCurrentSchema,
      integrityCheck,
      schemaEpoch,
      schemaHash,
      compatibleWithCurrentSchema,
      ...(compatibleWithCurrentSchema
        ? {}
        : {
            reason: `Incompatible backup schema (epoch=${schemaEpoch}, hash=${schemaHash}; expected epoch=${SCHEMA_EPOCH}, hash=${BASELINE_SCHEMA_HASH})`,
          }),
    };
  } catch (err) {
    return {
      ok: false,
      integrityCheck: "error",
      schemaEpoch: null,
      schemaHash: null,
      compatibleWithCurrentSchema: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    db?.close();
  }
}

// --- 2. Logical Workspace Export ---

export function exportWorkspaceBundle(
  storage: SqliteStorage,
  fsStorage: LocalFsStorage,
  options: {
    workspaceId: string;
    sourceHostId: string;
    includeArtifactBlobs?: boolean;
    nowIso?: () => string;
  },
): WorkspaceExportBundle {
  const workspace = storage.workspaces.get(options.workspaceId);
  if (!workspace) {
    throw new Error(`Workspace not found: ${options.workspaceId}`);
  }

  const bots = storage.bots.list(workspace.id).reverse();
  const projects = storage.projects.list(workspace.id);
  const tasks = storage.tasks.list(workspace.id);
  const runs = storage.runs.list(workspace.id);
  const approvals = storage.approvals.list(workspace.id);
  const checkpoints = storage.checkpoints.list(workspace.id);
  const artifacts = storage.artifacts.list(workspace.id);
  const events = storage.events.list(workspace.id);

  const transcripts: Record<string, Record<string, unknown>[]> = {};
  for (const run of runs) {
    const lines = fsStorage.readTranscriptLines(workspace.id, run.id);
    if (lines.length > 0) {
      transcripts[run.id] = lines;
    }
  }

  const artifactBlobs: ExportedArtifactBlob[] = [];
  if (options.includeArtifactBlobs ?? true) {
    const seen = new Set<string>();
    for (const artifact of artifacts) {
      if (seen.has(artifact.sha256)) continue;
      seen.add(artifact.sha256);
      const bytes = fsStorage.readArtifactBytes(artifact.sha256);
      if (bytes) {
        artifactBlobs.push({
          sha256: artifact.sha256,
          byteSize: bytes.byteLength,
          dataBase64: bytes.toString("base64"),
        });
      }
    }
  }

  return {
    formatVersion: WORKSPACE_EXPORT_FORMAT_VERSION,
    exportedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
    sourceHostId: options.sourceHostId,
    schemaEpoch: SCHEMA_EPOCH,
    schemaHash: BASELINE_SCHEMA_HASH,
    workspace,
    projects,
    bots,
    botThreads: bots.flatMap((bot) => [
      ...storage.botLibrary.threads(bot),
      ...storage.botLibrary.threads(bot, { archived: true }),
    ]),
    botMemories: bots.flatMap((bot) => storage.botLibrary.memories(bot).reverse()),
    botMemoryDecisions: storage.botLibrary.decisions(workspace.id),
    botPlans: storage.botPlans.listWorkspace(workspace.id),
    botTurns: storage.bots.listTurns(workspace.id),
    tasks,
    runs,
    approvals,
    checkpoints,
    artifacts,
    events,
    transcripts,
    artifactBlobs,
  };
}

export function writeWorkspaceExportFile(
  bundle: WorkspaceExportBundle,
  outputFilePath: string,
): { exportPath: string; sha256: string; byteSize: number; counts: WorkspaceExportCounts } {
  fs.mkdirSync(path.dirname(outputFilePath), { recursive: true, mode: 0o700 });
  const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
  fs.writeFileSync(outputFilePath, serialized, { encoding: "utf8", mode: 0o600 });
  const buf = Buffer.from(serialized, "utf8");
  return {
    exportPath: outputFilePath,
    sha256: createHash("sha256").update(buf).digest("hex"),
    byteSize: buf.byteLength,
    counts: summarizeExportBundle(bundle),
  };
}

export function readWorkspaceExportFile(inputFilePath: string): WorkspaceExportBundle {
  const raw = fs.readFileSync(inputFilePath, "utf8");
  const parsed = JSON.parse(raw) as Partial<WorkspaceExportBundle>;
  if (parsed.formatVersion !== WORKSPACE_EXPORT_FORMAT_VERSION) {
    throw new Error(
      `Unsupported workspace export formatVersion: ${String(parsed.formatVersion)} (expected ${WORKSPACE_EXPORT_FORMAT_VERSION})`,
    );
  }
  if (
    !parsed.workspace ||
    !Array.isArray(parsed.projects) ||
    !Array.isArray(parsed.tasks) ||
    !Array.isArray(parsed.bots) ||
    !Array.isArray(parsed.botPlans) ||
    !Array.isArray(parsed.botThreads) ||
    !Array.isArray(parsed.botMemories) ||
    !Array.isArray(parsed.botMemoryDecisions) ||
    !Array.isArray(parsed.botTurns)
  ) {
    throw new Error("Invalid workspace export bundle structure");
  }
  return parsed as WorkspaceExportBundle;
}

export function summarizeExportBundle(bundle: WorkspaceExportBundle): WorkspaceExportCounts {
  return {
    projects: bundle.projects.length,
    bots: bundle.bots.length,
    botTurns: bundle.botTurns.length,
    botThreads: bundle.botThreads.length,
    botMemories: bundle.botMemories.length,
    botMemoryDecisions: bundle.botMemoryDecisions.length,
    botPlans: bundle.botPlans.length,
    tasks: bundle.tasks.length,
    runs: bundle.runs.length,
    approvals: bundle.approvals.length,
    checkpoints: bundle.checkpoints.length,
    artifacts: bundle.artifacts.length,
    events: bundle.events.length,
    transcripts: Object.keys(bundle.transcripts).length,
    artifactBlobs: bundle.artifactBlobs.length,
  };
}

// --- 3. Cross-Machine Restore & Rebinding ---

export function importWorkspaceBundle(
  { storage, fsStorage }: { storage: SqliteStorage; fsStorage: LocalFsStorage },
  bundle: WorkspaceExportBundle,
  options: ImportWorkspaceOptions,
): ImportWorkspaceResult {
  if (bundle.formatVersion !== WORKSPACE_EXPORT_FORMAT_VERSION) {
    throw new Error(
      `Unsupported workspace export formatVersion: ${String(bundle.formatVersion)} (expected ${WORKSPACE_EXPORT_FORMAT_VERSION})`,
    );
  }
  if (bundle.schemaEpoch !== SCHEMA_EPOCH) {
    throw new Error(
      `Incompatible export schemaEpoch: ${bundle.schemaEpoch} (expected ${SCHEMA_EPOCH})`,
    );
  }

  return new WorkspaceImporter(storage, bundle, options).restore(fsStorage);
}

class WorkspaceImporter {
  private readonly targetWorkspaceId: string;
  private readonly restoredAt: string;
  private readonly pathMap;
  private readonly restoredBots = new Map<string, Bot>();
  private readonly threadIds = new Map<string, string>();
  private readonly turnIds = new Map<string, string>();
  private readonly projectRef = (id: string) => {
    const mapped = this.projectIdMap.get(id);
    if (!mapped) throw new Error("Invalid Bot project reference");
    return mapped;
  };
  private readonly makeId = (prefix: string, originalId: string): string =>
    this.targetWorkspaceId !== this.bundle.workspace.id
      ? `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`
      : originalId;
  private readonly projectIdMap = new Map<string, string>();
  private readonly taskIdMap = new Map<string, string>();
  private readonly runIdMap = new Map<string, string>();
  private readonly execIdMap = new Map<string, string>();
  private readonly approvalIdMap = new Map<string, string>();
  private readonly artifactIdMap = new Map<string, string>();
  private readonly checkpointIdMap = new Map<string, string>();

  private readonly changes = {
    downgradedRunIds: [] as string[],
    expiredApprovalIds: [] as string[],
    remappedProjectIds: [] as string[],
    unmappedProjectIds: [] as string[],
  };

  constructor(
    private readonly storage: SqliteStorage,
    private readonly bundle: WorkspaceExportBundle,
    private readonly options: ImportWorkspaceOptions,
  ) {
    this.targetWorkspaceId = options.targetWorkspaceId ?? bundle.workspace.id;
    if (storage.workspaces.get(this.targetWorkspaceId)) {
      throw new Error(
        `Workspace ${this.targetWorkspaceId} already exists on target host; pass targetWorkspaceId to import as a separate workspace`,
      );
    }
    this.restoredAt = (options.nowIso ?? (() => new Date().toISOString()))();
    this.pathMap = options.projectPathMap ?? {};
    const { projectIdMap, taskIdMap, runIdMap, execIdMap, checkpointIdMap, makeId } = this;
    for (const project of bundle.projects) {
      projectIdMap.set(project.id, makeId("proj", project.id));
    }
    for (const task of bundle.tasks) {
      taskIdMap.set(task.id, makeId("tsk", task.id));
    }
    for (const run of bundle.runs) {
      runIdMap.set(run.id, makeId("run", run.id));
      execIdMap.set(run.executionId, makeId("exec", run.executionId));
    }
    for (const approval of bundle.approvals)
      this.approvalIdMap.set(approval.id, makeId("apr", approval.id));
    for (const artifact of bundle.artifacts)
      this.artifactIdMap.set(artifact.id, makeId("art", artifact.id));
    for (const checkpoint of bundle.checkpoints) {
      checkpointIdMap.set(checkpoint.id, makeId("chk", checkpoint.id));
    }
  }

  restore(fsStorage: LocalFsStorage): ImportWorkspaceResult {
    const { bundle, storage, targetWorkspaceId, options } = this;
    const transcripts = new Map<string, Record<string, unknown>[]>();
    for (const [id, lines] of Object.entries(bundle.transcripts)) {
      const runId = this.runIdMap.get(id);
      if (!runId || !Array.isArray(lines)) throw new Error("Invalid workspace transcript");
      transcripts.set(
        runId,
        lines.map((line) => ({
          ...line,
          ...("runId" in line ? { runId } : {}),
          ...(typeof line.checkpointId === "string"
            ? { checkpointId: this.checkpointIdMap.get(line.checkpointId) ?? line.checkpointId }
            : {}),
        })),
      );
    }
    for (const blob of bundle.artifactBlobs) {
      fsStorage.storeArtifactBytes(Buffer.from(blob.dataBase64, "base64"), blob.sha256);
    }
    const staged = fsStorage.stageTranscripts(targetWorkspaceId, transcripts);
    try {
      storage.runInTransaction(
        () => {
          fsStorage.recoverImports((id) => !!storage.workspaces.get(id), targetWorkspaceId);
          this.restoreRecords();
          staged.publish();
        },
        { requireTopLevel: true },
      );
    } catch (error) {
      staged.rollback();
      throw error;
    }
    staged.finish();
    return {
      workspaceId: targetWorkspaceId,
      sourceHostId: bundle.sourceHostId,
      targetHostId: options.targetHostId,
      ...this.changes,
      counts: summarizeExportBundle(bundle),
    };
  }

  private restoreRecords() {
    const { bundle, storage, targetWorkspaceId, options, restoredAt } = this;
    const restoredWorkspace: Workspace = {
      ...bundle.workspace,
      id: targetWorkspaceId,
      updatedAt: restoredAt,
      version: bundle.workspace.version + 1,
    };
    storage.workspaces.insert(restoredWorkspace);

    this.restoreProjects();
    this.restoreRuns();
    this.restoreBots();
    this.restoreTurns();
    this.restoreMemories();
    this.restorePlans();
    this.restoreApprovals();
    this.restoreCheckpointsAndArtifacts();
    this.restoreEvents();
    storage.events.append({
      eventId: `evt_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: targetWorkspaceId,
      at: restoredAt,
      entityType: "workspace",
      entityId: targetWorkspaceId,
      kind: "workspace.restored",
      version: restoredWorkspace.version,
      payload: {
        sourceHostId: bundle.sourceHostId,
        targetHostId: options.targetHostId,
        ...this.changes,
      },
    });
  }

  private restoreProjects() {
    const { storage, bundle, targetWorkspaceId, restoredAt, pathMap, projectIdMap, taskIdMap } =
      this;
    for (const project of bundle.projects) {
      const nextProjectId = projectIdMap.get(project.id) ?? project.id;
      const remappedPath = pathMap[project.id] ?? pathMap[project.rootPath];
      if (remappedPath) {
        this.changes.remappedProjectIds.push(nextProjectId);
      } else {
        this.changes.unmappedProjectIds.push(nextProjectId);
      }

      const restoredProject: Project = {
        ...project,
        id: nextProjectId,
        workspaceId: targetWorkspaceId,
        rootPath: remappedPath ?? project.rootPath,
        updatedAt: restoredAt,
      };
      storage.projects.insert(restoredProject);
    }

    for (const task of bundle.tasks) {
      const restoredTask: Task = {
        ...task,
        id: taskIdMap.get(task.id) ?? task.id,
        workspaceId: targetWorkspaceId,
        projectId: projectIdMap.get(task.projectId) ?? task.projectId,
      };
      storage.tasks.insert(restoredTask);
    }
  }

  private restoreRuns() {
    const {
      storage,
      bundle,
      targetWorkspaceId,
      restoredAt,
      projectIdMap,
      taskIdMap,
      runIdMap,
      execIdMap,
      checkpointIdMap,
    } = this;
    // Insert runs ordered so parent runs precede forked children if present.
    const orderedRuns = sortRunsParentsFirst(bundle.runs);
    for (const run of orderedRuns) {
      const nextRunId = runIdMap.get(run.id) ?? run.id;
      const isActiveOnSource = NON_TERMINAL_RUN_STATUSES.has(run.status);
      if (isActiveOnSource) {
        this.changes.downgradedRunIds.push(nextRunId);
      }

      // Cross-machine restore never assumes Machine A's worktreePath exists or that active runs can resume.
      const restoredRun: Run = {
        id: nextRunId,
        workspaceId: targetWorkspaceId,
        taskId: taskIdMap.get(run.taskId) ?? run.taskId,
        projectId: projectIdMap.get(run.projectId) ?? run.projectId,
        executionId: execIdMap.get(run.executionId) ?? run.executionId,
        status: isActiveOnSource ? "interrupted" : run.status,
        executorMode: run.executorMode,
        environment: run.environment,
        lastCheck: run.lastCheck,
        mode: run.mode ?? "agent",
        harnessState: "finished",
        retryBlocked: run.retryBlocked ?? false,
        ...(run.summary ? { summary: run.summary } : {}),
        ...(run.modelProfile ? { modelProfile: run.modelProfile } : {}),
        ...(run.modelSelectionMode ? { modelSelectionMode: run.modelSelectionMode } : {}),
        ...(run.resolvedProvider ? { resolvedProvider: run.resolvedProvider } : {}),
        ...(run.resolvedModelId ? { resolvedModelId: run.resolvedModelId } : {}),
        ...(run.resolvedProfileName ? { resolvedProfileName: run.resolvedProfileName } : {}),
        ...(run.headSha ? { headSha: run.headSha } : {}),
        parentRunId: run.parentRunId ? (runIdMap.get(run.parentRunId) ?? run.parentRunId) : null,
        forkFromCheckpointId: run.forkFromCheckpointId
          ? (checkpointIdMap.get(run.forkFromCheckpointId) ?? run.forkFromCheckpointId)
          : null,
        ...(run.baseSha ? { baseSha: run.baseSha } : {}),
        createdAt: run.createdAt,
        updatedAt: isActiveOnSource ? restoredAt : run.updatedAt,
        version: isActiveOnSource ? run.version + 1 : run.version,
      };
      storage.runs.insert(restoredRun);
    }
  }

  private restoreBots() {
    const { storage, bundle, targetWorkspaceId, makeId, restoredBots, projectRef } = this;
    for (const record of bundle.bots) {
      const bot = BotSchema.parse(record);
      if (bot.workspaceId !== bundle.workspace.id || restoredBots.has(bot.id))
        throw new Error("Invalid Bot in workspace export");
      const restored: Bot = {
        ...bot,
        folders: [],
        id: makeId("bot", bot.id),
        workspaceId: targetWorkspaceId,
      };
      storage.bots.insert(restored);
      for (const folder of bot.folders) {
        const mapped = projectRef(folder.id);
        if (folder.workspaceId !== bot.workspaceId) throw new Error("Invalid Bot folder");
        // Paths from another host never authorize access to this host.
        if (this.changes.remappedProjectIds.includes(mapped))
          storage.bots.bind(restored, mapped, "read");
      }
      restoredBots.set(bot.id, restored);
    }
  }

  private restoreTurns() {
    const {
      storage,
      bundle,
      targetWorkspaceId,
      makeId,
      runIdMap,
      restoredBots,
      threadIds,
      turnIds,
      projectRef,
    } = this;
    for (const record of bundle.botTurns) {
      const turn = BotTurnSchema.parse(record);
      const bot = restoredBots.get(turn.botId);
      const runId = turn.runId && runIdMap.get(turn.runId);
      if (!bot || turn.workspaceId !== bundle.workspace.id || (turn.runId && !runId))
        throw new Error("Invalid Bot conversation in workspace export");
      const key = JSON.stringify([turn.botId, turn.threadId]);
      const threadId = threadIds.get(key) ?? makeId("thread", turn.threadId);
      threadIds.set(key, threadId);
      const id = makeId("turn", turn.id);
      if (turnIds.has(turn.id)) throw new Error("Duplicate Bot turn");
      turnIds.set(turn.id, id);
      storage.bots.append({
        ...turn,
        id,
        workspaceId: targetWorkspaceId,
        botId: bot.id,
        threadId,
        projectIds: turn.projectIds?.map(projectRef),
        references: turn.references.map((ref) => ({
          ...ref,
          projectId: projectRef(ref.projectId),
        })),
        runId: runId ?? null,
      });
    }
    for (const record of bundle.botThreads) {
      const thread = BotThreadSchema.parse(record);
      const bot = restoredBots.get(thread.botId);
      const key = JSON.stringify([thread.botId, thread.threadId]);
      const threadId = threadIds.get(key);
      if (!bot || thread.workspaceId !== bundle.workspace.id || !threadId)
        throw new Error("Invalid Bot thread");
      storage.botLibrary.editThread(bot, {
        ...thread,
        threadId,
        workspaceId: targetWorkspaceId,
        botId: bot.id,
      });
    }
  }

  private restoreMemories() {
    const {
      storage,
      bundle,
      targetWorkspaceId,
      makeId,
      runIdMap,
      restoredBots,
      turnIds,
      projectRef,
    } = this;
    const accepted = new Set(
      bundle.botMemoryDecisions.filter((item) => item.accepted === true).map((item) => item.turnId),
    );
    for (const record of bundle.botMemories) {
      const memory = BotMemorySchema.parse(record);
      const bot = restoredBots.get(memory.botId);
      if (
        !bot ||
        memory.workspaceId !== bundle.workspace.id ||
        (memory.key !== null && botMemoryKey("", memory.key) !== memory.key)
      )
        throw new Error("Invalid Bot memory");
      const projectId = memory.projectId === null ? null : projectRef(memory.projectId);
      const sourceTurnId = memory.sourceTurnId && turnIds.get(memory.sourceTurnId);
      const sourceRunId = memory.sourceRunId && runIdMap.get(memory.sourceRunId);
      if (memory.sourceRunId) {
        const turn = sourceRunId && storage.bots.find(bot, "run_id", sourceRunId);
        if (
          !sourceRunId ||
          !turn ||
          memory.sourceTurnId ||
          !projectId ||
          turn.projectIds?.length !== 1 ||
          turn.projectIds[0] !== projectId ||
          storage.runs.get(sourceRunId)?.projectId !== projectId
        )
          throw new Error("Invalid Bot lesson source");
      }
      if (memory.sourceTurnId) {
        const turn = sourceTurnId && storage.bots.find(bot, "id", sourceTurnId);
        const projects = turn ? (turn.projectIds ?? []) : [];
        if (
          !turn ||
          !accepted.has(memory.sourceTurnId) ||
          (projectId === null
            ? projects.length !== 0
            : projects.length !== 1 || projects[0] !== projectId)
        )
          throw new Error("Invalid Bot memory source");
      }
      storage.botLibrary.save(
        {
          ...memory,
          id: makeId("memo", memory.id),
          workspaceId: targetWorkspaceId,
          botId: bot.id,
          projectId,
          sourceTurnId: sourceTurnId ?? null,
          sourceRunId: sourceRunId ?? null,
        },
        false,
      );
    }
    for (const decision of bundle.botMemoryDecisions) {
      const id = turnIds.get(decision.turnId);
      if (!id || typeof decision.accepted !== "boolean")
        throw new Error("Invalid Bot memory decision");
      storage.botLibrary.decide(id, decision.accepted);
    }
  }

  private restorePlans() {
    const { storage, bundle, targetWorkspaceId, makeId, restoredBots, threadIds, projectRef } =
      this;
    for (const record of bundle.botPlans) {
      const plan = BotPlanSchema.parse(record);
      const bot = restoredBots.get(plan.botId);
      const threadId = threadIds.get(JSON.stringify([plan.botId, plan.threadId]));
      if (!bot || plan.workspaceId !== bundle.workspace.id || !threadId)
        throw new Error("Invalid Bot plan in workspace export");
      // Goal state, delivery history and automatic authorization stay on the source host.
      storage.botPlans.insert({
        ...plan,
        id: makeId("plan", plan.id),
        workspaceId: targetWorkspaceId,
        botId: bot.id,
        threadId,
        projectId: projectRef(plan.projectId),
        goalId: null,
        paused: "restored",
        version: plan.version + 1,
      });
    }
  }

  private restoreApprovals() {
    const { storage, bundle, targetWorkspaceId, restoredAt, runIdMap, execIdMap } = this;
    for (const approval of bundle.approvals) {
      const nextApprovalId = this.approvalIdMap.get(approval.id)!;
      const wasPending = approval.status === "pending";
      if (wasPending) {
        this.changes.expiredApprovalIds.push(nextApprovalId);
      }

      const restoredApproval: Approval = {
        ...approval,
        id: nextApprovalId,
        workspaceId: targetWorkspaceId,
        runId: runIdMap.get(approval.runId) ?? approval.runId,
        executionId: execIdMap.get(approval.executionId) ?? approval.executionId,
        status: wasPending ? "expired" : approval.status,
        ...(wasPending
          ? { resolvedAt: restoredAt }
          : approval.resolvedAt
            ? { resolvedAt: approval.resolvedAt }
            : {}),
        version: wasPending ? approval.version + 1 : approval.version,
      };
      storage.approvals.insert(restoredApproval);
    }
  }

  private restoreCheckpointsAndArtifacts() {
    const { storage, bundle, targetWorkspaceId, runIdMap, checkpointIdMap } = this;
    for (const checkpoint of bundle.checkpoints) {
      storage.checkpoints.insert({
        ...checkpoint,
        id: checkpointIdMap.get(checkpoint.id) ?? checkpoint.id,
        workspaceId: targetWorkspaceId,
        runId: runIdMap.get(checkpoint.runId) ?? checkpoint.runId,
      });
    }

    for (const artifact of bundle.artifacts) {
      storage.artifacts.insert({
        ...artifact,
        id: this.artifactIdMap.get(artifact.id)!,
        workspaceId: targetWorkspaceId,
        ...(artifact.runId ? { runId: runIdMap.get(artifact.runId) ?? artifact.runId } : {}),
      });
    }
  }

  private restoreEvents() {
    const ids = new WorkspaceIdRemapper({
      workspace: new Map([[this.bundle.workspace.id, this.targetWorkspaceId]]),
      project: this.projectIdMap,
      task: this.taskIdMap,
      run: this.runIdMap,
      approval: this.approvalIdMap,
      checkpoint: this.checkpointIdMap,
      artifact: this.artifactIdMap,
      execution: this.execIdMap,
      pty: new Map(),
      review_comment: new Map(),
    });
    // Local-only entities have no restored rows, but their historical IDs must stay consistent.
    for (const event of this.bundle.events) {
      if (event.entityType === "pty" || event.entityType === "review_comment")
        ids.register(event, this.makeId(event.entityType, event.entityId));
    }
    for (const event of this.bundle.events) {
      this.storage.events.restore({
        ...event,
        eventId: this.makeId("evt", event.eventId),
        workspaceId: this.targetWorkspaceId,
        entityId: ids.lookup(event.entityType, event.entityId),
        payload: ids.payload(event.payload, event.entityType),
      });
    }
  }
}

function sortRunsParentsFirst(runs: readonly Run[]): Run[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const visited = new Set<string>();
  const ordered: Run[] = [];

  const visit = (run: Run): void => {
    if (visited.has(run.id)) return;
    if (run.parentRunId && byId.has(run.parentRunId)) {
      const parent = byId.get(run.parentRunId);
      if (parent) visit(parent);
    }
    visited.add(run.id);
    ordered.push(run);
  };

  for (const run of runs) {
    visit(run);
  }
  return ordered;
}

// --- 4. Redacted Diagnostic Bundle ---

const STRIPPED_KEYS = new Set([
  "prompt",
  "content",
  "diff",
  "screentext",
  "body",
  "password",
  "passwordhash",
  "token",
  "accesstoken",
  "refreshtoken",
  "secret",
  "authorization",
  "apikey",
  "privatekey",
  "cookie",
]);

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{10,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /(?:password|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,
];

export function redactDiagnosticString(value: string, counter: { count: number }): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, () => {
      counter.count += 1;
      return "[REDACTED]";
    });
  }
  return out;
}

export function sanitizeDiagnosticPayload(
  value: unknown,
  counter: { count: number },
  depth = 0,
): unknown {
  if (depth > 6) {
    return "[TRUNCATED]";
  }
  if (typeof value === "string") {
    return redactDiagnosticString(value, counter);
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeDiagnosticPayload(item, counter, depth + 1));
  }
  if (typeof value === "object") {
    const sanitized: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (STRIPPED_KEYS.has(key.toLowerCase())) {
        counter.count += 1;
        sanitized[key] =
          typeof val === "string" ? `[REDACTED_CONTENT len=${val.length}]` : "[REDACTED_CONTENT]";
      } else {
        sanitized[key] = sanitizeDiagnosticPayload(val, counter, depth + 1);
      }
    }
    return sanitized;
  }
  return String(value);
}

export function createDiagnosticBundle(
  storage: SqliteStorage,
  options: {
    hostId: string;
    maxEventsPerWorkspace?: number;
    nowIso?: () => string;
  },
): RedactedDiagnosticBundle {
  const counter = { count: 0 };
  const maxEvents = options.maxEventsPerWorkspace ?? 100;
  const stats = storage.diagnostics.stats();
  const workspaces = storage.workspaces.list();

  const workspaceSummaries: DiagnosticWorkspaceSummary[] = workspaces.map((ws) => {
    const projects = storage.projects.list(ws.id);
    const tasks = storage.tasks.list(ws.id);
    const runs = storage.runs.list(ws.id);
    const runStatusCounts: Record<string, number> = {};
    for (const run of runs) {
      runStatusCounts[run.status] = (runStatusCounts[run.status] ?? 0) + 1;
    }

    const allEvents = storage.events.list(ws.id);
    const recentEvents: DiagnosticEventEntry[] = allEvents.slice(-maxEvents).map((evt) => {
      const sanitized = sanitizeDiagnosticPayload(evt.payload, counter);
      return {
        eventId: evt.eventId,
        workspaceSeq: evt.workspaceSeq,
        at: evt.at,
        entityType: evt.entityType,
        entityId: evt.entityId,
        kind: evt.kind,
        version: evt.version,
        payloadSummary:
          sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
            ? (sanitized as Record<string, unknown>)
            : { value: sanitized },
      };
    });

    return {
      workspaceId: ws.id,
      name: redactDiagnosticString(ws.name, counter),
      projectCount: projects.length,
      taskCount: tasks.length,
      runStatusCounts,
      recentEvents,
    };
  });

  return {
    formatVersion: DIAGNOSTIC_BUNDLE_FORMAT_VERSION,
    generatedAt: (options.nowIso ?? (() => new Date().toISOString()))(),
    hostId: options.hostId,
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    schema: {
      epoch: SCHEMA_EPOCH,
      hash: BASELINE_SCHEMA_HASH,
    },
    tableCounts: stats.tableCounts,
    outboxByStatus: stats.outboxByStatus,
    workspaces: workspaceSummaries,
    redactionCount: counter.count,
  };
}

export function writeDiagnosticBundleFile(
  bundle: RedactedDiagnosticBundle,
  outputFilePath: string,
): { bundlePath: string; sha256: string; byteSize: number; redactionCount: number } {
  fs.mkdirSync(path.dirname(outputFilePath), { recursive: true, mode: 0o700 });
  const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
  fs.writeFileSync(outputFilePath, serialized, { encoding: "utf8", mode: 0o600 });
  const buf = Buffer.from(serialized, "utf8");
  return {
    bundlePath: outputFilePath,
    sha256: createHash("sha256").update(buf).digest("hex"),
    byteSize: buf.byteLength,
    redactionCount: bundle.redactionCount,
  };
}
