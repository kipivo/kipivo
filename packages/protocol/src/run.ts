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

export const projectKind = z.enum(["git", "directory"]);
export type ProjectKind = z.infer<typeof projectKind>;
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
    authorUserId: id.nullable(),
    createdAt: z.iso.datetime(),
  })
  .refine(orderedLines);
export const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const maxArtifactBytes = 2 * 1024 * 1024;
export const artifactKind = z.enum([
  "diff",
  "checks",
  "preview",
  "raw_log",
  "visual_preview",
  "ai_review",
]);
export const runnerArtifactKind = artifactKind.exclude(["ai_review"]);
const durationMs = z.number().int().min(0).max(2_147_483_647);
const checkTimings = z
  .array(
    z.strictObject({
      name: z
        .string()
        .min(1)
        .max(200)
        .refine((name) => !name.includes("\0")),
      durationMs,
      ok: z.boolean(),
    }),
  )
  .max(32);
export const executionTimings = z.strictObject({
  worktreeMs: durationMs.optional(),
  executorMs: durationMs.optional(),
  checks: checkTimings.optional(),
});
export const mergeTimings = z.strictObject({ mergeMs: durationMs });
export const runTimings = executionTimings.extend({
  queuedMs: durationMs.optional(),
  mergeMs: durationMs.optional(),
});
export type RunTimings = z.infer<typeof runTimings>;

const previewItem = z
  .strictObject({
    label: z.string().min(1).max(240),
    beforeFileId: id.optional(),
    afterFileId: id.optional(),
  })
  .refine((item) => !!item.beforeFileId || !!item.afterFileId);
export const visualPreviewManifest = z
  .strictObject({
    items: z.array(previewItem).max(10),
  })
  .refine(({ items }) => {
    const ids = items.flatMap(({ beforeFileId, afterFileId }) =>
      [beforeFileId, afterFileId].filter((id) => id !== undefined),
    );
    return ids.length <= 10 && new Set(ids.map((id) => id.toLowerCase())).size === ids.length;
  });

const reviewNotes = z.array(z.string().trim().min(1).max(500)).max(8);
export const aiReview = z.strictObject({
  risk: z.enum(["low", "medium", "high"]),
  summary: z.string().trim().min(1).max(2_000),
  security: reviewNotes,
  missingTests: reviewNotes,
  breakingChanges: reviewNotes,
});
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
export const promptMaxLength = 32_000;
export const prompt = z.string().trim().min(1).max(promptMaxLength);
export const runFlowMode = z.enum(["run", "analyze_then_do", "wait_for_go"]);
export type RunFlowMode = z.infer<typeof runFlowMode>;
export const runInputText = z
  .string()
  .trim()
  .min(1)
  .max(4_096)
  .refine((text) => !text.includes("\0"));
export const runInputKind = z.enum(["steer", "queue"]);
export type RunInputKind = z.infer<typeof runInputKind>;
export const executorFeatures = z.strictObject({
  flow_modes: z.array(runFlowMode).min(1).max(3),
  questions: z.literal(true).optional(),
  steer: z.literal(true).optional(),
  queue: z.literal(true).optional(),
});
export const profileLabel = z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/);
export const runnerLabel = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);
export const runnerLabels = z.array(runnerLabel).max(32);
export const capabilities = z.strictObject({
  executors: z.array(executorName).max(64),
  labels: runnerLabels.optional(),
  max_concurrency: z.number().int().min(1).max(64),
  cleanup_push: z.literal(true).optional(),
  approval_requests: z.literal(true).optional(),
  attachment_pull: z.literal(true).optional(),
  checkpoints: z.literal(true).optional(),
  merge_strategies: z.literal(true).optional(),
  run_evidence: z.literal(true).optional(),
  changed_files: z.literal(true).optional(),
  interactive_prompts: z.literal(true).optional(),
  run_steer: z.literal(true).optional(),
  executor_features: z.record(executorName, executorFeatures).optional(),
  webhook_isolation: z.array(executorName).nonempty().max(64).optional(),
  executor_profiles: z.record(executorName, z.array(profileLabel).max(32)).optional(),
});

type Capabilities = z.infer<typeof capabilities>;

export function supportsRunFlow(
  caps: Capabilities | null | undefined,
  executor: string,
  mode: RunFlowMode = "run",
) {
  return (
    mode === "run" ||
    !!(
      caps?.interactive_prompts &&
      caps.executors.includes(executor) &&
      caps.executor_features?.[executor]?.flow_modes?.includes(mode)
    )
  );
}

export function supportsRunInput(
  caps: Capabilities | null | undefined,
  executor: string,
  kind: RunInputKind,
) {
  return !!(
    caps?.run_steer &&
    caps.executors.includes(executor) &&
    caps.executor_features?.[executor]?.[kind]
  );
}

export function availableExecutorProfiles(
  capabilities: readonly (Capabilities | null | undefined)[],
  executor: string,
): string[] {
  return [
    ...new Set(capabilities.flatMap((item) => item?.executor_profiles?.[executor] ?? [])),
  ].sort();
}

export function availableRunFlows(
  capabilities: readonly (Capabilities | null)[],
  executor: string,
) {
  return runFlowMode.options.filter(
    (mode) => mode === "run" || capabilities.some((caps) => supportsRunFlow(caps, executor, mode)),
  );
}
