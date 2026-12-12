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
