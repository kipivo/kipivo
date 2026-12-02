import { z } from "zod";
import { fileIds } from "./files";
import {
  artifactKind,
  runnerLabels,
  checkpointRestoreStatus,
  deliveryMode,
  errorCode,
  eventCursor,
  executorName,
  id,
  label,
  modelName,
  prompt,
  profileLabel,
  reviewComment,
  reviewCommentInput,
  runEvent,
  runFlowMode,
  runInputText,
  runStatus,
  runTimings,
  sha,
} from "./run";
import { empty, workspaceId, projectId, runId, time, read, limitedRead, write } from "./rpc-base";

const taskId = z.object({ taskId: id });
const taskFields = z.object({
  title: label,
  prompt,
  fileIds: fileIds.optional(),
  requiredLabels: runnerLabels.optional(),
});
const task = taskFields.extend({ id, projectId: id, status: z.enum(["open", "closed"]) });
const run = z.object({
  id,
  taskId: id,
  fileIds: fileIds.optional(),
  projectId: id.optional(),
  workspaceId: id.optional(),
  botId: id.nullable().optional(),
  messageId: id.nullable().optional(),
  parentRunId: id.nullable(),
  parentMessageId: id.nullable().optional(),
  subagentLabel: label.nullable().optional(),
  runnerId: id.nullable(),
  executor: executorName,
  flowMode: runFlowMode.optional(),
  profile: profileLabel.nullable().optional(),
  model: modelName.nullable(),
  branch: z.string().nullable(),
  baseSha: sha.nullable(),
  headSha: sha.nullable(),
  mergedSha: sha.nullable(),
  deliveryMode: deliveryMode.optional(),
  checkpointSha: sha.nullable().optional(),
  timings: runTimings.nullable().optional(),
  checkpointRestoreStatus: checkpointRestoreStatus.nullable().optional(),
  checkpointRestoreBranch: z.string().nullable().optional(),
  checkpointRestoreError: errorCode.nullable().optional(),
  status: runStatus,
  feedback: z.string().nullable(),
  summary: z.string().nullable(),
  errorCode: errorCode.nullable(),
  createdAt: time,
  startedAt: time.nullable(),
  finishedAt: time.nullable(),
});
const artifact = z.object({
  kind: artifactKind,
  content: z.string(),
  truncated: z.boolean(),
  fileId: id.nullable().optional(),
});

export const runContracts = {
  tasks: {
    list: read.input(projectId).output(z.array(task)),
    create: write.input(projectId.merge(taskFields)).output(task),
  },
  runs: {
    pendingReviews: limitedRead.input(empty).output(
      z
        .array(
          z.object({
            workspaceId: id,
            projectId: id,
            taskId: id,
            runId: id,
            title: label,
            checks: z.enum(["passed", "failed", "unavailable"]),
          }),
        )
        .max(5),
    ),
    list: read.input(taskId).output(z.array(run)),
    get: read.input(runId).output(run),
    listWorkspace: read
      .input(
        workspaceId.extend({
          projectId: id.optional(),
          botId: id.optional(),
          status: runStatus.optional(),
          limit: z.number().int().min(1).max(100).default(30),
        }),
      )
      .output(z.array(run.extend({ title: label.optional() }))),
    dispatch: write
      .input(
        workspaceId
          .merge(projectId)
          .merge(taskFields.omit({ fileIds: true }))
          .extend({
            executor: executorName,
            model: modelName.optional(),
            flowMode: runFlowMode.optional(),
          }),
      )
      .output(run),
    create: write
      .input(
        taskId.extend({
          executor: executorName,
          profile: profileLabel.optional(),
          model: modelName.optional(),
          flowMode: runFlowMode.optional(),
        }),
      )
      .output(run),
    steer: write
      .input(runId.extend({ message: runInputText }))
      .output(z.strictObject({ inputId: id })),
    queueFollowUp: write
      .input(runId.extend({ message: runInputText }))
      .output(z.strictObject({ inputId: id })),
    cancel: write.input(runId).output(run),
    approve: write
      .input(
        runId.extend({
          headSha: sha,
          confirmTruncated: z.boolean().optional(),
          deliveryMode: deliveryMode.default("squash"),
        }),
      )
      .output(run),
    followUp: write.input(runId.extend({ feedback: prompt })).output(run),
    restoreCheckpoint: write.input(runId).output(run),
    reject: write
      .input(
        runId
          .extend({
            feedback: prompt.optional(),
            inlineComments: z.array(reviewCommentInput).max(50).optional(),
          })
          .refine(({ feedback, inlineComments }) => !!feedback || !!inlineComments?.length),
      )
      .output(run),
    listReviewComments: limitedRead.input(runId).output(z.array(reviewComment)),
    resolveConflict: write.input(runId).output(run),
    retry: write.input(runId).output(run),
    listArtifacts: read.input(runId).output(z.array(artifact)),
  },
  listEvents: read.input(runId.extend({ afterSeq: eventCursor })).output(z.array(runEvent)),
};
