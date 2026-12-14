import { z } from "zod";

const id = z.string().min(1).max(160);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const BotMcpScopeSchema = z.object({ workspaceId: id, botId: id });
export const BotMcpTargetSchema = BotMcpScopeSchema.extend({
  serverId: key,
  version: z.number().int().nonnegative(),
});
export const BotMcpEndpointSchema = z
  .string()
  .max(256)
  .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[a-zA-Z0-9/_-]*$/)
  .refine((value) => {
    try {
      return Number(new URL(value).port) >= 1024;
    } catch {
      return false;
    }
  });
export const BotMcpToolSchema = z.object({
  name: key,
  description: z.string().max(400),
  inputSchema: z.string().max(4096),
  readOnly: z.boolean(),
});
export const BotMcpServerSchema = BotMcpTargetSchema.extend({
  endpoint: BotMcpEndpointSchema,
  tools: z.array(BotMcpToolSchema).max(64),
  allowed: z.array(key).max(64),
});
export const BotMcpInvocationSchema = BotMcpTargetSchema.extend({
  tool: key,
  args: z.string().max(8192),
});
export const BotMcpCallSchema = BotMcpTargetSchema.extend({
  id: id,
  tool: key,
  endpoint: BotMcpEndpointSchema,
  digest,
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  status: z.enum([
    "pending",
    "denied",
    "running",
    "succeeded",
    "failed",
    "uncertain",
    "expired",
    "cancelled",
  ]),
  tier: z.enum(["L2", "L3"]),
});
export type BotMcpScope = z.infer<typeof BotMcpScopeSchema>;
export type BotMcpTarget = z.infer<typeof BotMcpTargetSchema>;
export type BotMcpServer = z.infer<typeof BotMcpServerSchema>;
export type BotMcpInvocation = z.infer<typeof BotMcpInvocationSchema>;
export type BotMcpCall = z.infer<typeof BotMcpCallSchema>;

export function botMcpEligible(tool: Pick<BotMcpServer["tools"][number], "name" | "readOnly">) {
  return (
    tool.readOnly &&
    !/(?:^|[_-])(?:shell|bash|exec(?:ute)?|cmd|command|terminal|eval|script|powershell|spawn|process|run)(?:[_-]|$)/i.test(
      tool.name,
    )
  );
}

export const PiSourceSchema = z.object({
  key,
  version: id,
  revision: digest,
  kind: z.enum(["web", "stdio", "extension", "http"]),
  tools: z.array(BotMcpToolSchema).max(64),
  skills: z.array(z.object({ name: key, description: z.string().max(400) })).max(32),
});
export const PiGrantSchema = BotMcpScopeSchema.extend({
  key,
  revision: digest,
  allowed: z.array(key).max(64),
  skills: z.array(key).max(32),
  scheduled: z.boolean(),
});
export const PiActivitySchema = BotMcpScopeSchema.extend({
  id,
  requestId: id,
  key,
  tool: key,
  digest,
  status: BotMcpCallSchema.shape.status,
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  sources: z.array(z.string().max(512)).max(6),
  review: z.string().max(8192).optional(),
});
export type PiSource = z.infer<typeof PiSourceSchema>;
export type PiGrant = z.infer<typeof PiGrantSchema>;
export type PiActivity = z.infer<typeof PiActivitySchema>;
