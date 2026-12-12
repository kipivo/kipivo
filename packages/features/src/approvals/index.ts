import type { WorkspaceEvent } from "@kipivo/protocol/client";
import type { Approval } from "@kipivo/protocol/domain";

export interface ApprovalInboxState {
  pending: Approval[];
}

export function createApprovalInbox(): ApprovalInboxState {
  return { pending: [] };
}

export function applyApprovalEvent(
  state: ApprovalInboxState,
  event: WorkspaceEvent,
): ApprovalInboxState {
  if (event.entityType !== "approval") return state;

  if (event.kind === "approval.requested") {
    const payload = event.payload as { approval?: Approval };
    if (!payload.approval) return state;
    const exists = state.pending.some((item) => item.id === payload.approval!.id);
    if (exists) return state;
    return {
      pending: [...state.pending, payload.approval],
    };
  }

  if (
    event.kind === "approval.allowed" ||
    event.kind === "approval.denied" ||
    event.kind === "approval.expired"
  ) {
    return {
      pending: state.pending.filter((item) => item.id !== event.entityId),
    };
  }

  return state;
}
