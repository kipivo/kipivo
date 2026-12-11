import { oc } from "@orpc/contract";
import {
  CommandEnvelopeSchema,
  HelloRequestSchema,
  HelloResponseSchema,
  WorkspaceEventSchema,
} from "@kipivo/protocol/client";
import {
  CommandErrorCodeSchema,
  EntityIdSchema,
  ProjectKindSchema,
  ProjectSchema,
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
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
    cursorRow: z.number().int().nonnegative(),
    cursorCol: z.number().int().nonnegative(),
    screenText: z.string(),
    seq: z.number().int().nonnegative(),
  })
  .nullable();

export const WorkspaceExportCountsSchema = z.object({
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

export const coreContract = {
  health: oc.output(
    z.object({
      status: z.literal("ok"),
      version: z.string(),
      hostId: EntityIdSchema,
      runnerConnected: z.boolean(),
    }),
  ),
  hello: oc.input(HelloRequestSchema).output(HelloResponseSchema),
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
  daemon: {
    shutdown: oc
      .input(z.object({ reason: z.string().optional() }).optional())
      .output(z.object({ ok: z.literal(true) })),
  },
};

export type CoreContract = typeof coreContract;
