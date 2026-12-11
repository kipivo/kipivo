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
  daemon: {
    shutdown: oc
      .input(z.object({ reason: z.string().optional() }).optional())
      .output(z.object({ ok: z.literal(true) })),
  },
};

export type CoreContract = typeof coreContract;
