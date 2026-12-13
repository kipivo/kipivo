import { botMcpContract } from "./bot-mcp.js";
import { botWorkbenchContract, replyProgress } from "./bot-workbench.js";
import { botAutomationsContract } from "./bot-automations.js";
import { botKnowledgeContract } from "./bot-knowledge.js";
import { botLibraryContract } from "./bot-library.js";
import { botJobsContract } from "./bot-jobs.js";
import { botPlansContract } from "./bot-plans.js";
import { assistantContract } from "./assistant.js";
import { botStudioContract } from "./bot-studio.js";
import { oc } from "@orpc/contract";
import {
  CommandEnvelopeSchema,
  HelloRequestSchema,
  HelloResponseSchema,
  WorkspaceEventSchema,
} from "@kipivo/protocol/client";
import {
  ApprovalSchema,
  BotConfigSchema,
  BotAccessSchema,
  BotHistoryEntrySchema,
  BotScopeSchema,
  BotSchema,
  BotQuestionSchema,
  BotConsultSchema,
  BotConsultPreviewSchema,
  BotConsultContextSchema,
  BotTurnSchema,
  BotThreadSchema,
  CheckpointSchema,
  CommandErrorCodeSchema,
  PtyDimensionSchema,
  EntityIdSchema,
  ProjectKindSchema,
  ProjectSchema,
  ReviewCommentSchema,
  RunSchema,
  TaskSchema,
  WorkspaceSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";

export const CommandResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    commandId: EntityIdSchema,
    replayed: z.boolean(),
    workspaceSeq: z.number().int().positive(),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({
    ok: z.literal(false),
    commandId: EntityIdSchema,
    code: CommandErrorCodeSchema,
    message: z.string(),
  }),
]);

export const SearchHitSchema = z.object({
  entityType: z.string(),
  entityId: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  snippet: z.string(),
});

export const SkillSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  scope: z.enum(["project", "global", "builtin"]),
  sourcePath: z.string(),
});

export const PtySnapshotOutputSchema = z
  .object({
    ptyId: EntityIdSchema,
    cols: PtyDimensionSchema,
    rows: PtyDimensionSchema,
    cursorRow: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
    screenText: z.string(),
    seq: z.number().int().nonnegative(),
  })
  .nullable();

export const WorkspaceExportCountsSchema = z.object({
  bots: z.number().int().nonnegative(),
  botThreads: z.number().int().nonnegative(),
  botMemories: z.number().int().nonnegative(),
  botMemoryDecisions: z.number().int().nonnegative(),
  botTurns: z.number().int().nonnegative(),
  botPlans: z.number().int().nonnegative(),
  projects: z.number().int().nonnegative(),
  tasks: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
  approvals: z.number().int().nonnegative(),
  checkpoints: z.number().int().nonnegative(),
  artifacts: z.number().int().nonnegative(),
  events: z.number().int().nonnegative(),
  transcripts: z.number().int().nonnegative(),
  artifactBlobs: z.number().int().nonnegative(),
});

export const OnlineBackupOutputSchema = z.object({
  backupPath: z.string().min(1),
  manifestPath: z.string().min(1),
  createdAt: z.string().min(1),
  hostId: EntityIdSchema,
  schemaEpoch: z.string().min(1),
  schemaHash: z.string().min(1),
  pagesCopied: z.number().int().nonnegative(),
  dbByteSize: z.number().int().nonnegative(),
  dbSha256: z.string().min(1),
});

export const BackupVerificationOutputSchema = z.object({
  ok: z.boolean(),
  integrityCheck: z.string().min(1),
  schemaEpoch: z.string().nullable(),
  schemaHash: z.string().nullable(),
  compatibleWithCurrentSchema: z.boolean(),
  reason: z.string().optional(),
});

export const ExportWorkspaceOutputSchema = z.object({
  exportPath: z.string().min(1),
  workspaceId: EntityIdSchema,
  sha256: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  counts: WorkspaceExportCountsSchema,
});

export const ImportWorkspaceOutputSchema = z.object({
  workspaceId: EntityIdSchema,
  sourceHostId: EntityIdSchema,
  targetHostId: EntityIdSchema,
  downgradedRunIds: z.array(EntityIdSchema),
  expiredApprovalIds: z.array(EntityIdSchema),
  remappedProjectIds: z.array(EntityIdSchema),
  unmappedProjectIds: z.array(EntityIdSchema),
  counts: WorkspaceExportCountsSchema,
});

export const DiagnosticExportOutputSchema = z.object({
  bundlePath: z.string().min(1),
  sha256: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  redactionCount: z.number().int().nonnegative(),
  workspaceCount: z.number().int().nonnegative(),
});

export const GoalOutputSchema = z.object({
  goalId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  title: z.string().min(1),
  kind: z.enum(["outcome", "ongoing"]),
  state: z.enum(["active", "paused", "completed", "archived"]),
  domain: z.string().nullable(),
  description: z.string().nullable(),
  rules: z.array(z.string()),
  doneWhen: z.array(z.string()),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  revision: z.number().int().positive(),
});

export const GoalTaskOutputSchema = z.object({
  taskId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  goalId: EntityIdSchema,
  worker: z.enum(["human", "agent"]),
  state: z.enum(["open", "in_progress", "awaiting_confirmation", "done", "cancelled"]),
  title: z.string().min(1),
  description: z.string().optional(),
  doneWhen: z.array(z.string()),
  blockedBy: z.array(z.string()),
  checkAt: z.string().nullable(),
  dueAt: z.string().nullable(),
  confirmationSummary: z.string().nullable().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  revision: z.number().int().positive(),
});

export const GoalProgressOutputSchema = z.object({
  progressId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  goalId: EntityIdSchema,
  recordedAt: z.string().min(1),
  summary: z.string().min(1),
  content: z.string().optional(),
});

export const MemoryEntryOutputSchema = z.object({
  id: EntityIdSchema,
  workspaceId: EntityIdSchema,
  key: z.string().min(1),
  value: z.string().min(1),
  sourceRef: z.string().min(1),
  recordedAt: z.string().min(1),
  conflict: z.boolean(),
  conflictingValues: z.array(z.string()),
});

export const RoutineOutputSchema = z.object({
  routineId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  goalId: EntityIdSchema.nullable(),
  name: z.string().min(1),
  intervalSeconds: z.number().int().positive(),
  prompt: z.string().min(1),
  enabled: z.boolean(),
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const modelSource = z
  .object({
    profileName: z.string().trim().min(1).max(120),
    modelRevision: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const coreContract = {
  botPlans: botPlansContract,
  botLibrary: botLibraryContract,
  assistant: assistantContract,
  botStudio: botStudioContract,
  botWorkbench: botWorkbenchContract,
  botJobs: botJobsContract,
  botAutomations: botAutomationsContract,
  botMcp: botMcpContract,
  botKnowledge: botKnowledgeContract,
  health: oc.output(
    z.object({
      status: z.literal("ok"),
      version: z.string(),
      hostId: EntityIdSchema,
      runnerConnected: z.boolean(),
    }),
  ),
  hello: oc.input(HelloRequestSchema).output(HelloResponseSchema),
  bots: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema.optional() })).output(z.array(BotSchema)),
    create: oc.input(BotConfigSchema).output(BotSchema),
    update: oc
      .input(
        BotScopeSchema.extend({
          ...BotConfigSchema.partial().shape,
          expectedSkills: BotConfigSchema.shape.skills,
        }),
      )
      .output(BotSchema),
    bindFolder: oc
      .input(
        BotScopeSchema.extend({
          rootPath: z.string().min(1).max(4096),
          name: BotConfigSchema.shape.name.optional(),
          access: BotAccessSchema,
        }),
      )
      .output(BotSchema),
    access: oc
      .input(BotScopeSchema.extend({ projectId: EntityIdSchema, access: BotAccessSchema }))
      .output(BotSchema),
    unbind: oc.input(BotScopeSchema.extend({ projectId: EntityIdSchema })).output(BotSchema),
    remember: oc
      .input(BotScopeSchema.extend({ memory: z.string().trim().max(4000) }))
      .output(BotSchema),
    threads: oc.input(BotScopeSchema).output(z.array(BotThreadSchema)),
    history: oc
      .input(BotScopeSchema.extend({ threadId: EntityIdSchema, before: EntityIdSchema.optional() }))
      .output(z.array(BotHistoryEntrySchema)),
    stop: oc
      .input(BotQuestionSchema.pick({ workspaceId: true, botId: true, requestId: true }))
      .output(z.boolean()),
    progress: replyProgress,
    source: oc
      .input(
        BotScopeSchema.extend({ turnId: EntityIdSchema, index: z.number().int().min(0).max(31) }),
      )
      .output(z.object({ startLine: z.number().int().positive(), lines: z.array(z.string()) })),
    brief: oc
      .input(
        BotScopeSchema.extend({ since: z.string().datetime(), before: EntityIdSchema.optional() }),
      )
      .output(
        z.object({
          observedAt: z.string(),
          active: z.number(),
          attention: z.number(),
          completed: z.number(),
          next: z.string().nullable(),
          changes: z.array(
            z.object({
              runId: EntityIdSchema,
              projectId: EntityIdSchema,
              updatedAt: z.string(),
              status: z.string(),
              check: z.string().optional(),
              guarded: z.boolean(),
            }),
          ),
        }),
      ),
    consultPreview: oc.input(BotConsultPreviewSchema).output(BotConsultContextSchema),
    consult: oc.input(BotConsultSchema).output(
      z.array(
        z.object({
          name: z.string(),
          answer: z.string().optional(),
          error: z.string().optional(),
        }),
      ),
    ),
    stopConsult: oc
      .input(BotConsultSchema.pick({ botId: true, workspaceId: true, requestId: true }))
      .output(z.boolean()),
    ask: oc.input(BotQuestionSchema).output(BotTurnSchema),
    execute: oc
      .input(
        BotScopeSchema.extend({
          projectId: EntityIdSchema,
          turnId: EntityIdSchema,
          environment: BotConfigSchema.shape.environment,
          modelProfile: BotConfigSchema.shape.modelProfile,
          prompt: z.string().trim().min(1).max(8000),
          confirm: z.literal(true),
          remoteDeviceId: EntityIdSchema.optional(),
        }),
      )
      .output(z.object({ runId: EntityIdSchema })),
  },
  workspaces: {
    list: oc.output(z.array(WorkspaceSchema)),
    create: oc.input(z.object({ name: z.string().min(1) })).output(WorkspaceSchema),
  },
  projects: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(ProjectSchema)),
    register: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          name: z.string().min(1),
          kind: ProjectKindSchema,
          rootPath: z.string().min(1),
          defaultBranch: z.string().min(1).optional(),
        }),
      )
      .output(ProjectSchema),
  },
  tasks: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(TaskSchema)),
  },
  runs: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(RunSchema)),
    diff: oc.input(z.object({ runId: EntityIdSchema })).output(
      z.object({
        runId: EntityIdSchema,
        diff: z.string(),
        source: z.enum(["worktree", "unavailable"]),
        expectedHeadSha: z.string().optional(),
        digest: z.string().optional(),
      }),
    ),
  },
  approvals: {
    preview: oc
      .input(ApprovalSchema.pick({ workspaceId: true, id: true, digest: true }))
      .output(z.string().nullable()),
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(ApprovalSchema)),
  },
  checkpoints: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(CheckpointSchema)),
  },
  reviews: {
    list: oc.input(z.object({ runId: EntityIdSchema })).output(z.array(ReviewCommentSchema)),
  },
  commands: {
    execute: oc.input(CommandEnvelopeSchema).output(CommandResultSchema),
  },
  events: {
    list: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          afterSeq: z.number().int().nonnegative(),
          limit: z.number().int().positive().max(500).optional(),
        }),
      )
      .output(z.array(WorkspaceEventSchema)),
  },
  search: {
    query: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          query: z.string(),
          limit: z.number().int().positive().max(100).optional(),
        }),
      )
      .output(z.array(SearchHitSchema)),
  },
  skills: {
    list: oc.output(z.array(SkillSummarySchema)),
  },
  pty: {
    list: oc
      .input(z.object({ workspaceId: EntityIdSchema, projectId: EntityIdSchema }))
      .output(z.array(EntityIdSchema)),
    snapshot: oc.input(z.object({ ptyId: EntityIdSchema })).output(PtySnapshotOutputSchema),
  },
  backup: {
    create: oc
      .input(z.object({ outputDir: z.string().min(1).optional() }).optional())
      .output(OnlineBackupOutputSchema),
    verify: oc
      .input(z.object({ backupDbPath: z.string().min(1) }))
      .output(BackupVerificationOutputSchema),
    exportWorkspace: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          outputPath: z.string().min(1).optional(),
          includeArtifactBlobs: z.boolean().optional(),
        }),
      )
      .output(ExportWorkspaceOutputSchema),
    importWorkspace: oc
      .input(
        z.object({
          inputPath: z.string().min(1),
          projectPathMap: z.record(z.string(), z.string()).optional(),
          targetWorkspaceId: EntityIdSchema.optional(),
        }),
      )
      .output(ImportWorkspaceOutputSchema),
  },
  diagnostics: {
    export: oc
      .input(
        z
          .object({
            outputPath: z.string().min(1).optional(),
            maxEventsPerWorkspace: z.number().int().positive().max(500).optional(),
          })
          .optional(),
      )
      .output(DiagnosticExportOutputSchema),
  },
  goals: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(GoalOutputSchema)),
    create: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          title: z.string().min(1),
          kind: z.enum(["outcome", "ongoing"]).optional(),
          domain: z.string().nullable().optional(),
          description: z.string().nullable().optional(),
          rules: z.array(z.string()).optional(),
          doneWhen: z.array(z.string()).optional(),
        }),
      )
      .output(GoalOutputSchema),
    addTask: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          goalId: EntityIdSchema,
          worker: z.enum(["human", "agent"]).optional(),
          state: z
            .enum(["open", "in_progress", "awaiting_confirmation", "done", "cancelled"])
            .optional(),
          title: z.string().min(1),
          description: z.string().optional(),
          doneWhen: z.array(z.string()).optional(),
          blockedBy: z.array(z.string()).optional(),
          checkAt: z.string().nullable().optional(),
          dueAt: z.string().nullable().optional(),
          confirmationSummary: z.string().nullable().optional(),
        }),
      )
      .output(GoalTaskOutputSchema),
    recordProgress: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          goalId: EntityIdSchema,
          summary: z.string().min(1),
          content: z.string().optional(),
        }),
      )
      .output(GoalProgressOutputSchema),
  },
  memory: {
    list: oc
      .input(z.object({ workspaceId: EntityIdSchema }))
      .output(z.array(MemoryEntryOutputSchema)),
    record: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          key: z.string().min(1),
          value: z.string().min(1),
          sourceRef: z.string().min(1),
        }),
      )
      .output(MemoryEntryOutputSchema),
    resolveConflict: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          key: z.string().min(1),
          chosenValue: z.string().min(1),
          sourceRef: z.string().min(1),
        }),
      )
      .output(MemoryEntryOutputSchema.nullable()),
  },
  routines: {
    list: oc.input(z.object({ workspaceId: EntityIdSchema })).output(z.array(RoutineOutputSchema)),
    create: oc
      .input(
        z.object({
          workspaceId: EntityIdSchema,
          goalId: EntityIdSchema.nullable().optional(),
          name: z.string().min(1),
          intervalSeconds: z.number().int().positive(),
          prompt: z.string().min(1),
        }),
      )
      .output(RoutineOutputSchema),
  },
  mcp: {
    list: oc.output(
      z.object({
        servers: z.array(
          z.object({
            serverId: z.string().min(1),
            transport: z.enum(["http_sse", "runner_stdio"]),
            endpoint: z.string().min(1),
            readOnlyByDefault: z.boolean().optional(),
          }),
        ),
        tools: z.array(
          z.object({
            serverId: z.string().min(1),
            toolName: z.string().min(1),
            description: z.string(),
            readOnly: z.boolean().optional(),
          }),
        ),
      }),
    ),
    register: oc
      .input(
        z.object({
          serverId: z.string().min(1),
          transport: z.enum(["http_sse", "runner_stdio"]),
          endpoint: z.string().min(1),
          args: z.array(z.string()).optional(),
          readOnlyByDefault: z.boolean().optional(),
          discover: z.boolean().optional(),
        }),
      )
      .output(
        z.object({
          serverId: z.string().min(1),
          discoveredToolCount: z.number().int().nonnegative(),
        }),
      ),
    remove: oc
      .input(z.object({ serverId: z.string().min(1) }))
      .output(z.object({ ok: z.literal(true), removed: z.boolean() })),
  },
  evolution: {
    bestOfN: oc
      .input(
        z.object({
          parentRunId: EntityIdSchema,
          baseSha: z.string().min(1),
          count: z.number().int().min(1).max(8),
          modelProfiles: z.array(z.string().min(1)).optional(),
          candidates: z
            .array(
              z.object({
                candidateId: z.string().min(1),
                baseSha: z.string().min(1),
                headSha: z.string().min(1),
                touchedFiles: z.array(z.string()),
                checksPassed: z.boolean(),
                checkScore: z.number().min(0).max(100),
                diffLinesChanged: z.number().int().nonnegative(),
                durationMs: z.number().int().nonnegative(),
                summary: z.string(),
              }),
            )
            .optional(),
        }),
      )
      .output(
        z.object({
          plans: z.array(
            z.object({
              candidateId: z.string(),
              parentRunId: z.string(),
              baseSha: z.string(),
              branchHint: z.string(),
              modelProfile: z.string(),
              ordinal: z.number().int().positive(),
            }),
          ),
          winnerCandidateId: z.string().nullable(),
          winnerCheckScore: z.number().nullable(),
          disqualifiedCount: z.number().int().nonnegative(),
          promotionSummary: z.string(),
        }),
      ),
  },
  providers: {
    remove: oc.input(modelSource).output(z.enum(["removed", "stale", "last", "in-use"])),
    availableModels: oc.input(modelSource).output(z.array(z.string())),
    addModel: oc
      .input(
        modelSource.extend({
          name: z.string().trim().min(1).max(120),
          modelId: z.string().trim().min(1).max(200),
        }),
      )
      .output(z.enum(["added", "duplicate", "stale"])),
    list: oc.output(
      z.array(
        z.object({
          name: z.string().min(1),
          provider: z.enum(["openai", "anthropic", "openai-compatible"]),
          modelId: z.string().min(1),
          baseUrl: z.string().optional(),
          secretKeyName: z.string().optional(),
          priority: z.number().int().optional(),
          hasApiKey: z.boolean(),
          modelRevision: z.string(),
        }),
      ),
    ),
    save: oc
      .input(
        z.object({
          profiles: z
            .array(
              z.object({
                name: z.string().min(1),
                provider: z.enum(["openai", "anthropic", "openai-compatible"]),
                modelId: z.string().min(1),
                baseUrl: z.string().optional(),
                secretKeyName: z.string().optional(),
                priority: z.number().int().optional(),
              }),
            )
            .min(1),
        }),
      )
      .output(z.object({ ok: z.literal(true), count: z.number().int().positive() })),
    test: oc.input(z.object({ profileName: z.string().min(1) })).output(
      z.object({
        ok: z.boolean(),
        profileName: z.string(),
        provider: z.string(),
        modelId: z.string(),
        catalog: z.enum(["listed", "missing", "invalid"]).optional(),
        detail: z.string(),
      }),
    ),
  },
  daemon: {
    shutdown: oc
      .input(z.object({ reason: z.string().optional() }).optional())
      .output(z.object({ ok: z.literal(true) })),
  },
};

export type CoreContract = typeof coreContract;
