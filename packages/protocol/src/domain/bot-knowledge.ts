import { z } from "zod";

export const KnowledgeIndexSchema = z.object({
  projectId: z.string().min(1),
  indexedAt: z.string().datetime(),
  revision: z.string(),
  files: z.number().int().nonnegative(),
  chunks: z.number().int().nonnegative(),
  truncated: z.boolean(),
  nextCheckAt: z.string().datetime().nullable(),
  checkedAt: z.string().datetime(),
  pausedReason: z.enum(["folder_changed", "scan_failed", "bot_disabled"]).nullable(),
});
export type KnowledgeIndex = z.infer<typeof KnowledgeIndexSchema>;
export const KnowledgeHitSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  path: z.string(),
  line: z.number().int().positive(),
  revision: z.string(),
  excerpt: z.string().max(640),
});
export type KnowledgeHit = z.infer<typeof KnowledgeHitSchema>;

export const KnowledgeModeSchema = z.enum(["keyword", "semantic", "hybrid"]);
export type KnowledgeMode = z.infer<typeof KnowledgeModeSchema>;

export const KnowledgeNoteInputSchema = z.object({
  kind: z.enum(["decision", "experience"]),
  text: z.string().trim().min(1).max(500),
  taskId: z.string().min(1).max(160).optional(),
  document: z
    .object({
      path: z.string().min(1).max(4096),
      line: z.number().int().positive(),
      revision: z.string().min(1).max(100),
    })
    .optional(),
});
export type KnowledgeNoteInput = z.infer<typeof KnowledgeNoteInputSchema>;

export const KnowledgeGraphSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["project", "document", "task", "decision", "experience"]),
      label: z.string(),
      noteId: z.string().optional(),
      taskId: z.string().optional(),
      document: KnowledgeNoteInputSchema.shape.document,
      stale: z.boolean().optional(),
    }),
  ),
  edges: z.array(z.object({ from: z.string(), to: z.string() })),
  truncated: z.boolean(),
});
export type KnowledgeGraph = z.infer<typeof KnowledgeGraphSchema>;

export const KnowledgePartnerSchema = z.object({
  jobId: z.string(),
  jobTitle: z.string(),
  recipientId: z.string(),
  recipientName: z.string(),
});
export type KnowledgePartner = z.infer<typeof KnowledgePartnerSchema>;
export const KnowledgeShareSchema = KnowledgePartnerSchema.extend({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  revision: z.string(),
  ownerId: z.string(),
  ownerName: z.string(),
  accepted: z.boolean(),
});
export type KnowledgeShare = z.infer<typeof KnowledgeShareSchema>;
