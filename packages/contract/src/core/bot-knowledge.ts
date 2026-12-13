import { oc } from "@orpc/contract";
import {
  BotScopeSchema,
  EntityIdSchema,
  KnowledgeIndexSchema,
  KnowledgeHitSchema,
  KnowledgeModeSchema,
  KnowledgeGraphSchema,
  KnowledgeNoteInputSchema,
  KnowledgeShareSchema,
  KnowledgePartnerSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";

const target = BotScopeSchema.extend({ projectId: EntityIdSchema });
const query = z.string().trim().min(1).max(240);
const mode = KnowledgeModeSchema.optional();
const confirmed = BotScopeSchema.extend({ id: EntityIdSchema, confirm: z.literal(true) });
const result = z.object({
  hits: z.array(KnowledgeHitSchema),
  staleProjectIds: z.array(EntityIdSchema),
});
export const botKnowledgeContract = {
  list: oc.input(BotScopeSchema).output(z.array(KnowledgeIndexSchema)),
  build: oc.input(target.extend({ confirm: z.literal(true) })).output(KnowledgeIndexSchema),
  autoRefresh: oc
    .input(target.extend({ enabled: z.boolean(), confirm: z.literal(true) }))
    .output(KnowledgeIndexSchema),
  clear: oc.input(target.extend({ confirm: z.literal(true) })).output(z.boolean()),
  search: oc
    .input(
      BotScopeSchema.extend({
        query,
        mode,
        projectIds: z.array(EntityIdSchema).min(1).max(32).optional(),
      }),
    )
    .output(result),
  graph: oc.input(target).output(KnowledgeGraphSchema),
  addNote: oc
    .input(target.extend({ note: KnowledgeNoteInputSchema, confirm: z.literal(true) }))
    .output(EntityIdSchema),
  forgetNote: oc.input(confirmed.extend({ projectId: EntityIdSchema })).output(z.boolean()),
  partners: oc.input(BotScopeSchema).output(z.array(KnowledgePartnerSchema)),
  shares: oc.input(BotScopeSchema).output(z.array(KnowledgeShareSchema)),
  share: oc
    .input(
      target.extend({
        jobId: EntityIdSchema,
        recipientId: EntityIdSchema,
        revision: z.string().min(1).max(100),
        confirm: z.literal(true),
      }),
    )
    .output(KnowledgeShareSchema),
  accept: oc.input(confirmed).output(KnowledgeShareSchema),
  revoke: oc.input(confirmed).output(z.boolean()),
  sharedSearch: oc.input(BotScopeSchema.extend({ id: EntityIdSchema, query, mode })).output(result),
};
