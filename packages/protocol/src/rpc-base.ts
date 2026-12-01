import { oc } from "@orpc/contract";
import { z } from "zod";
import { id } from "./run";

const base = oc.errors({
  INVALID_RUN_TRANSITION: {
    status: 409,
    data: z.object({ code: z.literal("invalid_run_transition") }),
  },
  STALE_HEAD: { status: 409, data: z.object({ code: z.literal("stale_head") }) },
  MERGE_STRATEGY_UNSUPPORTED: {
    status: 409,
    data: z.object({ code: z.literal("merge_strategy_unsupported") }),
  },
  CHECKPOINT_INVALID: { status: 409, data: z.object({ code: z.literal("checkpoint_invalid") }) },
  CHECKPOINT_FAILED: { status: 409, data: z.object({ code: z.literal("checkpoint_failed") }) },
  TRUNCATED_DIFF_UNCONFIRMED: {
    status: 409,
    data: z.object({ code: z.literal("truncated_diff_unconfirmed") }),
  },
});

export type RpcOperation = {
  actor: "user" | "runner";
  kind: "read" | "write" | "sensitive";
  rateLimit: boolean;
};

const readOperation = { actor: "user", kind: "read", rateLimit: false } satisfies RpcOperation;
const writeOperation = { actor: "user", kind: "write", rateLimit: true } satisfies RpcOperation;

export const read = base.meta(readOperation);
export const limitedRead = base.meta({ ...readOperation, rateLimit: true });
export const write = base.meta(writeOperation);
export const sensitive = base.meta({ ...writeOperation, kind: "sensitive" } satisfies RpcOperation);
export const runnerWrite = base.meta({
  actor: "runner",
  kind: "write",
  rateLimit: false,
} satisfies RpcOperation);

// These procedures already had only the built-in error map.
export const defaultErrorRead = oc.meta(readOperation);
export const defaultErrorWrite = oc.meta(writeOperation);

export const empty = z.object({});
export const workspaceId = z.object({ workspaceId: id });
export const projectId = z.object({ projectId: id });
export const runId = z.object({ runId: id });
export const botId = z.strictObject({ botId: id });
export const approvalId = z.strictObject({ approvalId: id });
export const time = z.iso.datetime();
