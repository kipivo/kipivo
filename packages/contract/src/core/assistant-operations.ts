import { oc } from "@orpc/contract";
import { z } from "zod";
import {
  AssistantScopeSchema as scope,
  BotQuestionSchema,
  BotTurnSchema,
  WorkflowInputSchema,
  WorkflowSchema,
  ProbeStateSchema,
} from "@kipivo/protocol/domain";
const id = z.string().min(1).max(160);
const confirm = z.literal(true);
const strings = z.array(z.string());
const workflow = scope.extend({ id, version: z.number().int(), confirm });
const run = scope.extend({ runId: id });
export const assistantOperations = {
  context: oc.input(BotQuestionSchema).output(
    z.object({
      digest: id,
      profile: id,
      model: z.string(),
      origin: z.string(),
      chars: z.number(),
      projects: strings,
      references: BotTurnSchema.shape.references,
      history: z.number(),
      older: z.number(),
      goal: z.string().optional(),
      runs: z.array(z.object({ id, status: id })),
      memories: strings,
      guides: strings,
      skills: strings,
      attachments: strings,
      instructions: z.string(),
      memory: z.string(),
    }),
  ),
  probeModel: oc
    .input(scope.extend({ modelRevision: BotQuestionSchema.shape.modelRevision.unwrap(), confirm }))
    .output(ProbeStateSchema),
  probe: oc
    .input(
      scope.extend({
        turnId: id,
        projectId: id,
        executor: id,
        revision: id,
        requestId: z.string().uuid(),
        environment: z.enum(["local", "container", "remote"]),
        confirm,
      }),
    )
    .output(z.object({ runId: id })),
  health: oc.input(run).output(z.object({ status: id, result: ProbeStateSchema.optional() })),
  recovery: oc.input(scope).output(
    z.array(
      z.object({
        runId: id,
        threadId: id,
        projectId: id,
        model: id,
        endpoint: z.string().optional(),
        environment: id,
        status: id,
        updatedAt: id,
        revision: id,
        blocked: z
          .enum(["approval", "managed", "executor", "changed", "unsafe", "offline", "busy"])
          .optional(),
        checkpoints: z.array(z.object({ id, label: z.string(), sha: id })),
      }),
    ),
  ),
  recover: oc
    .input(run.extend({ revision: id, checkpointId: id.optional(), confirm }))
    .output(z.object({ runId: id })),
  workflows: oc.input(scope).output(z.array(WorkflowSchema)),
  saveWorkflow: oc.input(WorkflowInputSchema.extend({ confirm })).output(WorkflowSchema),
  removeWorkflow: oc.input(workflow).output(z.boolean()),
  draftWorkflow: oc
    .input(workflow.extend({ requestId: z.string().uuid() }))
    .output(z.object({ jobId: id })),
  results: oc.input(scope.extend({ id })).output(z.array(z.object({ id, summary: z.string() }))),
};
