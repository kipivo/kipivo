import { oc } from "@orpc/contract";
import {
  BotScopeSchema,
  EntityIdSchema,
  KnowledgeIndexSchema,
  KnowledgeHitSchema,
} from "@kipivo/protocol/domain";
import { z } from "zod";

const target = BotScopeSchema.extend({ projectId: EntityIdSchema });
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
        query: z.string().trim().min(1).max(240),
        projectIds: z.array(EntityIdSchema).min(1).max(32).optional(),
      }),
    )
    .output(
      z.object({ hits: z.array(KnowledgeHitSchema), staleProjectIds: z.array(EntityIdSchema) }),
    ),
};
