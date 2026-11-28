import { z } from "zod";

export const runStatus = z.enum([
  "queued",
  "dispatching",
  "running",
  "cancelling",
  "awaiting_review",
  "merging",
  "merged",
  "rejected",
  "failed",
  "cancelled",
]);
export type RunStatus = z.infer<typeof runStatus>;

export const runTransitions: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ["dispatching", "cancelled"],
  dispatching: ["queued", "running", "cancelling"],
  running: ["awaiting_review", "failed", "cancelling"],
  cancelling: ["cancelled"],
  awaiting_review: ["merging", "rejected"],
  merging: ["merged", "awaiting_review"],
  merged: [],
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
  "protocol_incompatible",
  "stale_head",
  "truncated_diff_unconfirmed",
  "invalid_run_transition",
]);
export type ErrorCode = z.infer<typeof errorCode>;

export const id = z.uuidv7();
export const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const maxArtifactBytes = 2 * 1024 * 1024;
export const artifactKind = z.enum(["diff", "checks", "preview"]);
export const eventCursor = z.number().int().min(0).max(2_147_483_647);
export const runEvent = z.strictObject({
  seq: eventCursor.min(1),
  kind: z.string().min(1).max(80),
  payload: z.json(),
});
export const executorName = z.string().trim().min(1).max(80);
export const modelName = z.string().trim().min(1).max(200);
export const label = z.string().trim().min(1).max(200);
export const prompt = z.string().trim().min(1).max(32_000);
export const capabilities = z.strictObject({
  executors: z.array(executorName).max(64),
  max_concurrency: z.number().int().min(1).max(64),
});
