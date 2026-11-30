import { z } from "zod";

export const runStatus = z.enum([
  "queued",
  "dispatching",
  "running",
  "cancelling",
  "awaiting_review",
  "merging",
  "merged",
  "completed",
  "rejected",
  "failed",
  "cancelled",
]);
export type RunStatus = z.infer<typeof runStatus>;

export const runTransitions: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ["dispatching", "cancelled"],
  dispatching: ["queued", "running", "cancelling"],
  running: ["awaiting_review", "completed", "failed", "cancelling"],
  cancelling: ["cancelled"],
  awaiting_review: ["merging", "completed", "rejected"],
  merging: ["merged", "awaiting_review"],
  merged: [],
  completed: [],
  rejected: [],
  failed: [],
  cancelled: [],
};
export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return runTransitions[from].includes(to);
}
export function isTerminal(status: RunStatus): boolean {
  return runTransitions[status].length === 0;
}

export const mergeStrategy = z.enum(["squash", "rebase", "merge"]);
export type MergeStrategy = z.infer<typeof mergeStrategy>;
export const deliveryMode = z.enum(["squash", "keep_branch"]);
export type DeliveryMode = z.infer<typeof deliveryMode>;
export const checkpointRestoreStatus = z.enum(["pending", "restored", "failed"]);
export const checkpointError = z.enum(["checkpoint_invalid", "checkpoint_failed"]);

export const executionError = z.enum([
  "executor_failed",
  "timeout",
  "runner_lost",
  "binding_invalid",
]);
export const mergeError = z.enum(["merge_conflict", "checkout_dirty", "not_on_default_branch"]);
export const errorCode = z.enum([
  ...executionError.options,
  ...mergeError.options,
  ...checkpointError.options,
  "merge_strategy_unsupported",
  "protocol_incompatible",
  "stale_head",
  "truncated_diff_unconfirmed",
  "invalid_run_transition",
]);
export type ErrorCode = z.infer<typeof errorCode>;

export const id = z.uuidv7();
const reviewLine = z.number().int().min(1).max(2_147_483_647);
const commentFields = z.strictObject({
  filePath: z
    .string()
    .min(1)
    .max(2_000)
    .refine((value) => !value.includes("\0")),
  lineStart: reviewLine,
  lineEnd: reviewLine,
  side: z.enum(["old", "new"]),
  body: z
    .string()
    .trim()
    .min(1)
    .max(2_000)
    .refine((value) => !value.includes("\0")),
});
const orderedLines = ({ lineStart, lineEnd }: z.infer<typeof commentFields>) =>
  lineEnd >= lineStart;
export const reviewCommentInput = commentFields.refine(orderedLines);
export const reviewComment = commentFields
  .extend({
    id,
    runId: id,
    authorUserId: id,
    createdAt: z.iso.datetime(),
  })
  .refine(orderedLines);
export const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const maxArtifactBytes = 2 * 1024 * 1024;
export const artifactKind = z.enum(["diff", "checks", "preview"]);
export const eventCursor = z.number().int().min(0).max(2_147_483_647);
const eventSeq = eventCursor.min(1);
const eventText = z
  .string()
  .max(32_000)
  .refine((text) => !text.includes("\0"));
const agentText = z.strictObject({ text: eventText });
const toolCall = z.strictObject({
  toolCallId: eventText,
  title: eventText.optional(),
  status: eventText.optional(),
  detail: eventText.optional(),
});
const fileChange = z.strictObject({ path: eventText, operation: eventText.optional() });

function streamEvent<const Kind extends string, Payload extends z.ZodType>(
  kind: Kind,
  payload: Payload,
) {
  return z.strictObject({ seq: eventSeq, kind: z.literal(kind), payload });
}

export const streamRunEvent = z.discriminatedUnion("kind", [
  streamEvent("agent.message", agentText),
  streamEvent("agent.thought", agentText),
  streamEvent("tool.started", toolCall),
  streamEvent("tool.completed", toolCall),
  streamEvent("file.changed", fileChange),
]);
export type StreamRunEvent = z.infer<typeof streamRunEvent>;

const streamKinds = new Set<string>(streamRunEvent.options.map(({ shape }) => shape.kind.value));
export const runEvent = z.union([
  streamRunEvent,
  z.strictObject({
    seq: eventSeq,
    kind: z
      .string()
      .min(1)
      .max(80)
      .refine((kind) => !streamKinds.has(kind)),
    payload: z.json(),
  }),
]);
export const executorName = z.string().trim().min(1).max(80);
export const modelName = z.string().trim().min(1).max(200);
export const label = z.string().trim().min(1).max(200);
export const prompt = z.string().trim().min(1).max(32_000);
export const capabilities = z.strictObject({
  executors: z.array(executorName).max(64),
  max_concurrency: z.number().int().min(1).max(64),
  cleanup_push: z.literal(true).optional(),
  approval_requests: z.literal(true).optional(),
  attachment_pull: z.literal(true).optional(),
  checkpoints: z.literal(true).optional(),
  merge_strategies: z.literal(true).optional(),
});
