import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  BotMcpScopeSchema,
  BotMcpTargetSchema,
  BotMcpServerSchema,
  BotMcpCallSchema,
  BotMcpEndpointSchema,
  BotMcpInvocationSchema,
} from "@kipivo/protocol/domain";

const confirm = z.literal(true);
const decision = BotMcpCallSchema.pick({ id: true, digest: true });
export const botMcpContract = {
  list: oc.input(BotMcpScopeSchema).output(z.array(BotMcpServerSchema)),
  install: oc
    .input(BotMcpTargetSchema.extend({ endpoint: BotMcpEndpointSchema, confirm }).strict())
    .output(BotMcpServerSchema),
  permissions: oc
    .input(BotMcpTargetSchema.extend({ allowed: BotMcpServerSchema.shape.allowed, confirm }))
    .output(BotMcpServerSchema),
  remove: oc.input(BotMcpTargetSchema.extend({ confirm })).output(z.literal(true)),
  preview: oc.input(BotMcpInvocationSchema).output(BotMcpCallSchema),
  invoke: oc
    .input(BotMcpInvocationSchema.extend({ ...decision.shape, confirm }))
    .output(z.object({ call: BotMcpCallSchema, output: z.string().max(8192) })),
  cancel: oc.input(BotMcpScopeSchema.extend(decision.shape)).output(BotMcpCallSchema),
  history: oc
    .input(BotMcpScopeSchema.extend({ before: z.string().optional() }))
    .output(z.array(BotMcpCallSchema)),
};
