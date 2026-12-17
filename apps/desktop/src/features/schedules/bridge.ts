import {
  Schedules,
  type ScheduleCommand,
  type ScheduleConfirm,
  type ScheduleProposal,
  type ScheduleReceipt,
  type ScheduleResolve,
  type ScheduleReview,
} from "../../mygo.gen";
import { formatAppError } from "../../lib/app-error";

export async function resolveSchedule(input: ScheduleResolve, signal: AbortSignal) {
  signal.throwIfAborted();
  const proposal =
    input.providerId && input.modelId
      ? (await Schedules.invoke.with({ signal })({ translate: input })).translate
      : (await Schedules.query.with({ signal })({ resolve: input })).resolve;
  signal.throwIfAborted();
  if (!proposal) throw new Error("Missing schedule decision");
  return proposal;
}

export async function reviewSchedule(input: ScheduleReview, signal: AbortSignal) {
  signal.throwIfAborted();
  const { review } = await Schedules.query.with({ signal })({ review: input });
  signal.throwIfAborted();
  if (!review) throw new Error("Missing schedule review");
  return review;
}

function confirmCommand(operation: string, input: ScheduleConfirm): ScheduleCommand {
  switch (operation) {
    case "create":
      return { create: input };
    case "replace":
      return { replace: input };
    case "resume":
      return { resume: input };
    case "occurrence.retry":
      return { "occurrence.retry": input };
    default:
      throw new Error("Invalid schedule operation");
  }
}

// Persist only an opaque UUID, scoped to the original workspace and surface.
// Never reconstruct a command after a lost reply. Reconcile by reading it.
export function pendingKey(workspaceId: string, conversationId?: string) {
  return "kipivo.schedule.pending." + JSON.stringify([workspaceId, conversationId ?? null]);
}

const memoryPending = new Map<string, string>();

export function pendingID(key: string) {
  const fallback = memoryPending.get(key);
  if (fallback) return fallback;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function forgetPending(key: string, id: string) {
  if (memoryPending.get(key) === id) memoryPending.delete(key);
  try {
    if (localStorage.getItem(key) === id) localStorage.removeItem(key);
  } catch {
    /* Storage may be disabled. */
  }
}

export async function recoverSchedule(key: string, id: string, signal?: AbortSignal) {
  const read = signal ? Schedules.query.with({ signal }) : Schedules.query;
  const { receipt } = await read({ receipt: id });
  signal?.throwIfAborted();
  if (receipt?.requestId !== id) return;
  forgetPending(key, id);
  return receipt;
}

export async function confirmSchedule(
  key: string,
  proposal: ScheduleProposal,
  requestId: string,
): Promise<ScheduleReceipt> {
  if (!proposal.reviewId) throw new Error("Missing review");
  const inFlight = pendingID(key);
  if (inFlight && inFlight !== requestId) throw new Error("schedule.unknown");
  const command = confirmCommand(proposal.operation, { requestId, reviewId: proposal.reviewId });
  try {
    localStorage.setItem(key, requestId);
  } catch {
    memoryPending.set(key, requestId);
  }
  try {
    const { receipt } = await Schedules.invoke(command);
    if (
      !receipt ||
      receipt.requestId !== requestId ||
      receipt.reviewId !== proposal.reviewId ||
      receipt.operation !== proposal.operation
    )
      throw new Error("schedule.unknown");
    forgetPending(key, requestId);
    return receipt;
  } catch (error) {
    const recovered = await recoverSchedule(key, requestId).catch(() => undefined);
    if (recovered) {
      if (recovered.reviewId !== proposal.reviewId || recovered.operation !== proposal.operation) {
        throw new Error("schedule.request_conflict");
      }
      return recovered;
    }
    if (
      /schedule\.(?:changed|review_expired|config_changed|grant_required|request_conflict|invalid_input|busy)|STALE_SELECTION|REQUEST_CONFLICT|UNSUPPORTED_CAPABILITY/.test(
        String(error),
      )
    ) {
      forgetPending(key, requestId);
      throw error;
    }
    throw new Error("schedule.unknown", { cause: error });
  }
}

export function scheduleError(error: unknown) {
  return formatAppError(error, "操作未完成，请检查定时任务和当前设置。");
}
