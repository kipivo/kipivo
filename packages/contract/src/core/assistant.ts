import { assistantOperations } from "./assistant-operations.js";
import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  AssistantPolicySchema,
  AssistantScopeSchema as scope,
  AssistantReportSchema as report,
  AssistantSignalSchema,
  AssistantEventSchema,
  ExecutorChoiceSchema,
  InsightSchema,
} from "@kipivo/protocol/domain";
const id = z.string().min(1).max(160);
const confirm = z.literal(true);
const target = scope.extend({ turnId: id, projectId: id });
export const assistantContract = {
  ...assistantOperations,
  report: oc.input(scope).output(report),
  configure: oc.input(scope.extend({ policy: AssistantPolicySchema, confirm })).output(report),
  scan: oc.input(scope).output(report),
  post: oc.input(AssistantSignalSchema).output(AssistantEventSchema),
  dismiss: oc.input(scope.extend({ id })).output(z.boolean()),
  dismissMany: oc.input(scope.extend({ ids: z.array(id).min(1).max(200) })).output(report),
  snooze: oc
    .input(
      scope.extend({
        id,
        minutes: z.union([z.literal(0), z.literal(15), z.literal(60), z.literal(240)]),
      }),
    )
    .output(report),
  task: oc
    .input(
      scope.extend({
        goalId: id,
        taskId: id,
        revision: z.number().int(),
        done: z.boolean(),
        confirm,
      }),
    )
    .output(report),
  goal: oc
    .input(scope.extend({ goalId: id, state: z.enum(["active", "paused", "completed"]), confirm }))
    .output(report),
  advance: oc
    .input(
      scope.extend({
        goalId: id,
        requestId: z.string().uuid(),
        question: z.string().trim().min(1).max(1500),
        modelRevision: id,
        confirm,
      }),
    )
    .output(z.object({ threadId: id })),
  learn: oc
    .input(
      scope.extend({
        action: z.enum(["accept", "replace", "forget", "save"]),
        id: id.optional(),
        version: z.number().int().optional(),
        replaceId: id.optional(),
        replaceVersion: z.number().int().optional(),
        text: InsightSchema.shape.text.optional(),
        key: InsightSchema.shape.key.optional(),
        scope: InsightSchema.shape.scope.optional(),
        projectId: id.optional(),
        days: z.number().int().min(0).max(3650).optional(),
        confirm,
      }),
    )
    .output(report),
  digest: oc.input(z.object({ active: z.boolean() })).output(z.enum(["send", "skip", "defer"])),
  notices: oc
    .input(
      z.object({
        active: z.boolean(),
        claim: z.boolean(),
        includeUnclaimed: z.boolean().optional(),
      }),
    )
    .output(
      z.array(
        scope.extend({
          id,
          threadId: id.optional(),
          goalId: id.optional(),
          botName: z.string(),
          kind: AssistantEventSchema.shape.kind,
          subject: AssistantEventSchema.shape.subject,
          claimed: z.boolean(),
        }),
      ),
    ),
  executors: oc.input(target).output(z.array(ExecutorChoiceSchema)),
  execute: oc
    .input(
      target.extend({
        executor: id,
        revision: id,
        resume: z.boolean(),
        environment: z.enum(["local", "container", "remote"]),
        prompt: z.string().trim().min(1).max(8000),
        confirm,
      }),
    )
    .output(z.object({ runId: id })),
};
