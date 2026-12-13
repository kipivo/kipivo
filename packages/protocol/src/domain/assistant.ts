import { z } from "zod";

const id = z.string().min(1).max(160);
const slug = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
export const AssistantScopeSchema = z.object({ workspaceId: id, botId: id });
export type AssistantScope = z.infer<typeof AssistantScopeSchema>;
export const AssistantPolicySchema = z.object({
  version: z.number().int().nonnegative(),
  enabled: z.boolean(),
  language: z.enum(["en", "zh"]),
  learn: z.boolean(),
  follow: z.boolean(),
  profile: id.nullable(),
  reviewer: z.object({ name: id, revision: z.string().regex(/^[0-9a-f]{64}$/) }).nullable(),
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  limit: z.number().int().min(0).max(100),
  sources: z.array(slug).max(32),
  notify: z.boolean(),
  hourly: z.number().int().min(0).max(20),
  quietFrom: z.number().int().min(0).max(23),
  quietUntil: z.number().int().min(0).max(23),
});
export type AssistantPolicy = z.infer<typeof AssistantPolicySchema>;
export const AssistantEventSchema = z.object({
  id,
  kind: z.enum([
    "failure",
    "approval",
    "goal",
    "routine",
    "plugin",
    "completed",
    "check",
    "inactive",
  ]),
  source: id,
  subject: id,
  at: id,
  goalId: id.optional(),
  threadId: id.optional(),
  projectId: id.optional(),
  runId: id.optional(),
  remindAt: z.string().datetime().optional(),
  decision: z.enum(["record", "wait", "ask_human", "do"]),
  review: z.enum(["rules", "allow", "hold", "unavailable"]).optional(),
  reason: z.string().max(500),
  suggestion: z.string().max(600),
  via: z.enum(["rule", "model", "unavailable", "pending"]),
  read: z.boolean(),
  delivery: z.enum(["pending", "sent", "in_app", "suppressed", "deferred"]),
});
export type AssistantEvent = z.infer<typeof AssistantEventSchema>;
export const InsightSchema = z.object({
  id,
  scope: z.enum(["bot", "project", "account"]),
  projectId: id.nullable(),
  key: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(500),
  sourceId: id,
  source: z.enum(["turn", "run", "event", "manual"]),
  confidence: z.number().min(0).max(1),
  evidence: z.string().max(500),
  state: z.enum(["proposed", "accepted", "conflict", "expired", "replaced"]),
  uses: z.number().int(),
  lastUsed: id.nullable(),
  expiresAt: id.nullable(),
  createdAt: id,
  version: z.number().int(),
});
export type Insight = z.infer<typeof InsightSchema>;
export const AssistantSignalSchema = AssistantScopeSchema.extend({
  source: slug,
  nonce: id,
  goalId: id.optional(),
  summary: z.string().trim().min(1).max(160),
});
export type AssistantSignal = z.infer<typeof AssistantSignalSchema>;
export const ExecutorSchema = z
  .object({
    id: slug,
    label: z.string().trim().min(1).max(64),
    binary: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/),
    args: z.array(z.string().max(120)).max(16),
    resumeArgs: z.array(z.string().max(120)).max(16).optional(),
  })
  .strict();
export type ExecutorSpec = z.infer<typeof ExecutorSchema>;
// Declarative plugins only. A plugin never receives daemon credentials, tools or a database.
export const AssistantPluginSchema = z
  .object({ sources: z.array(slug).max(32), executors: z.array(ExecutorSchema).max(12) })
  .strict();
export type AssistantPlugin = z.infer<typeof AssistantPluginSchema>;
export function defineAssistantPlugin(plugin: AssistantPlugin) {
  return AssistantPluginSchema.parse(plugin);
}
export function createEventSource(
  source: string,
  post: (value: AssistantSignal) => Promise<unknown>,
) {
  slug.parse(source);
  return (input: Omit<AssistantSignal, "source">) =>
    post(AssistantSignalSchema.parse({ ...input, source }));
}
export const AssistantGoalSchema = z.object({
  id,
  title: z.string(),
  state: z.string(),
  threadId: id.optional(),
  progress: z.array(z.string()),
  tasks: z.array(
    z.object({
      id,
      title: z.string(),
      done: z.boolean(),
      revision: z.number(),
      dueAt: z.string().nullable(),
    }),
  ),
  doneWhen: z.array(z.string()),
  open: z.number(),
  done: z.number(),
  updatedAt: id,
  job: z.boolean(),
});
export const AssistantReportSchema = z.object({
  policy: AssistantPolicySchema,
  events: z.array(AssistantEventSchema),
  insights: z.array(InsightSchema),
  goals: z.array(AssistantGoalSchema),
  sources: z.array(slug),
  calls: z.number(),
  profiles: z.array(
    z.object({
      name: id,
      revision: id,
      endpoint: z.string(),
      local: z.boolean(),
      ready: z.boolean(),
    }),
  ),
  daily: z.array(
    z.object({
      day: id,
      finished: z.number(),
      failed: z.number(),
      pending: z.number(),
      decisions: z.number(),
      progress: z.number(),
    }),
  ),
});
export const ExecutorChoiceSchema = z.object({
  id: slug,
  label: z.string(),
  binary: z.string(),
  available: z.boolean(),
  probeRunId: id.optional(),
  revision: id,
  session: z.boolean(),
  resumable: z.boolean(),
});

export const ProbeStateSchema = z.enum(["ready", "missing", "auth", "failed", "unverified"]);
export type ProbeState = z.infer<typeof ProbeStateSchema>;
