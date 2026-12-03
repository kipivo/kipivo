import { z } from "zod";
import {
  approvalAnswers,
  approvalContext,
  approvalPlan,
  approvalPreview,
  approvalQuestions,
  approvalTarget,
} from "./bot";
import { fileIds } from "./files";
import {
  runnerArtifactKind,
  capabilities,
  checkpointError,
  eventCursor,
  executionError,
  executionTimings,
  executorName,
  id,
  label,
  mergeError,
  mergeStrategy,
  mergeTimings,
  modelName,
  prompt,
  profileLabel,
  runEvent,
  runFlowMode,
  runInputText,
  sha,
} from "./run";

export const runnerProtocolVersion = 1;
const progress = z.strictObject({ run_id: id, last_acked_seq: eventCursor });
const hello = z.strictObject({
  type: z.literal("hello"),
  protocol_version: z.number().int().positive(),
  runner_version: label,
  kind: z.enum(["local", "sandbox"]).optional(),
  capabilities,
  active_runs: z.array(progress).max(256),
});
const welcome = z.strictObject({
  type: z.literal("welcome"),
  ok: z.literal(true),
  protocol_version: z.literal(runnerProtocolVersion),
  resume: z.array(progress),
  cleanup_run_ids: z.array(id),
  approval_requests: z.literal(true).optional(),
  interactive_prompts: z.literal(true).optional(),
});
const incompatible = z.strictObject({
  type: z.literal("welcome"),
  ok: z.literal(false),
  protocol_version: z.literal(runnerProtocolVersion),
  error_code: z.literal("protocol_incompatible"),
});
export const runStart = z.strictObject({
  type: z.literal("run.start"),
  run_id: id,
  project_id: id,
  prompt,
  feedback: prompt.optional(),
  executor: executorName,
  model: modelName.optional(),
  base_ref: label.optional(),
  parent_head_sha: sha.optional(),
  attachment_ids: fileIds.optional(),
  flow_mode: runFlowMode.optional(),
  profile: profileLabel.optional(),
  webhook_isolation: z.literal(true).optional(),
});
const cancel = z.strictObject({ type: z.literal("run.cancel"), run_id: id });
const merge = z.strictObject({
  type: z.literal("run.merge"),
  run_id: id,
  head_sha: sha,
  strategy: mergeStrategy.optional(),
});
const restoredBranch = z.string().refine((branch) => {
  const match = /^kipivo\/restore\/([0-9a-f-]{36})-[0-9a-f]{12}$/.exec(branch);
  return !!match && id.safeParse(match[1]).success;
});
const restoreCheckpoint = z.strictObject({
  type: z.literal("run.restore_checkpoint"),
  run_id: id,
  target_sha: sha,
});
const cleanup = z.strictObject({ type: z.literal("run.cleanup"), run_id: id });
const approvalRequest = z
  .strictObject({
    type: z.literal("run.approval_request"),
    run_id: id,
    request_id: id,
    kind: z.enum(["shell_command", "external_action", "agent_question", "plan_review"]),
    target: approvalTarget,
    description: z
      .string()
      .max(4_096)
      .refine((value) => !value.includes("\0"))
      .optional(),
    context: approvalContext.optional(),
    patch_preview: approvalPreview.optional(),
    patch_truncated: z.boolean().optional(),
    questions: approvalQuestions.optional(),
    plan_markdown: approvalPlan.optional(),
  })
  .refine(
    (request) =>
      (request.kind === "agent_question") === (request.questions !== undefined) &&
      (request.kind === "plan_review") === (request.plan_markdown !== undefined) &&
      (!request.patch_truncated || request.patch_preview !== undefined),
  );
const approvalDecision = z.strictObject({
  type: z.literal("run.approval_decision"),
  run_id: id,
  request_id: id,
  decision: z.enum(["approve", "reject"]),
  note: runInputText.optional(),
  answers: approvalAnswers.optional(),
});
const steer = z.strictObject({
  type: z.literal("run.steer"),
  run_id: id,
  steer_id: id,
  message: runInputText,
});
const queue = z.strictObject({
  type: z.literal("run.queue"),
  run_id: id,
  queue_id: id,
  message: runInputText,
});
const inputReceived = z.strictObject({
  type: z.literal("run.input_received"),
  run_id: id,
  input_id: id,
});
const accepted = z.strictObject({
  type: z.literal("run.accepted"),
  run_id: id,
  branch: label.nullable(),
  base_sha: sha.nullable(),
});
const events = z.strictObject({
  type: z.literal("events"),
  run_id: id,
  events: z.array(runEvent).min(1).max(20),
});
const ack = z.strictObject({ type: z.literal("ack"), run_id: id, seq: eventCursor });
const artifact = z.strictObject({
  type: z.literal("artifact"),
  run_id: id,
  kind: runnerArtifactKind,
  content: z.string(),
  truncated: z.boolean(),
  file_id: id.optional(),
});
function pathBytes(path: string) {
  let bytes = 0;
  for (const char of path) {
    const code = char.codePointAt(0)!;
    if (code >= 0xd800 && code <= 0xdfff) return Infinity;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export const changedFilePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !/^[a-z]:/i.test(path) &&
      !Array.from(path).some((char) => char === "\\" || char.charCodeAt(0) < 32) &&
      path.split("/").every((part) => part && part !== "." && part !== ".."),
  );
export const changedFilePaths = z
  .array(changedFilePath)
  .max(2048)
  .refine(
    (paths) =>
      new Set(paths).size === paths.length &&
      paths.reduce((size, path) => size + pathBytes(path), 0) <= 262144,
  );

const finished = z.discriminatedUnion("outcome", [
  z.strictObject({
    type: z.literal("run.finished"),
    run_id: id,
    outcome: z.literal("ok"),
    head_sha: sha.nullable(),
    checkpoint_sha: sha.optional(),
    changed_files: changedFilePaths.optional(),
    timings: executionTimings.optional(),
    summary: z.string().max(32_000),
  }),
  z.strictObject({
    type: z.literal("run.finished"),
    run_id: id,
    outcome: z.literal("error"),
    head_sha: sha.nullable(),
    summary: z.string().max(32_000),
    error_code: executionError,
    timings: executionTimings.optional(),
  }),
]);
const cancelled = z.strictObject({ type: z.literal("run.cancelled"), run_id: id });
const merged = z.strictObject({
  type: z.literal("merge.succeeded"),
  run_id: id,
  merged_sha: sha,
  timings: mergeTimings.optional(),
});
const conflicted = z.strictObject({
  type: z.literal("merge.conflict"),
  run_id: id,
  error_code: mergeError,
});
const checkpointRestored = z.strictObject({
  type: z.literal("checkpoint.restored"),
  run_id: id,
  restored_sha: sha,
  branch: restoredBranch,
});
const checkpointFailed = z.strictObject({
  type: z.literal("checkpoint.failed"),
  run_id: id,
  error_code: checkpointError,
});
const ping = z.strictObject({ type: z.literal("ping") });
const pong = z.strictObject({ type: z.literal("pong") });

export const runnerMessage = z.union([
  hello,
  accepted,
  approvalRequest,
  inputReceived,
  events,
  artifact,
  finished,
  cancelled,
  merged,
  conflicted,
  checkpointRestored,
  checkpointFailed,
  ping,
  pong,
]);
export const serverMessage = z.union([
  welcome,
  incompatible,
  runStart,
  cancel,
  merge,
  restoreCheckpoint,
  cleanup,
  approvalDecision,
  steer,
  queue,
  ack,
  ping,
  pong,
]);
export type RunnerMessage = z.infer<typeof runnerMessage>;
export type ServerMessage = z.infer<typeof serverMessage>;
