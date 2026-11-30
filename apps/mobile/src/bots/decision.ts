import type { RpcInput, RpcOutput } from "@kipivo/protocol";

export type Approval = RpcOutput["approvals"]["get"];
export type Decision = Omit<RpcInput["approvals"]["decide"], "approvalId">;
export type ApprovalChoice = "approve" | "keep_branch" | "reject" | "allow";

export function approvalDecision(
  approval: Approval,
  choice: ApprovalChoice,
  confirmed: boolean,
  feedback = "",
): Decision | undefined {
  if (approval.status !== "pending") return;
  if (choice === "reject") {
    if (!confirmed) return;
    const note = feedback.trim();
    return {
      decision: "reject",
      ...(note &&
        (approval.kind === "merge_diff"
          ? { feedback: note }
          : approval.payload.acceptsNote
            ? { note }
            : {})),
    };
  }
  if (approval.kind === "merge_diff" && !approval.payload.headSha) return;
  if (choice === "keep_branch" && approval.kind !== "merge_diff") return;
  const truncated = approval.payload.requiresTruncationConfirmation;
  if (!confirmed && (truncated || choice === "allow")) return;
  return {
    decision: "approve",
    ...(choice === "allow" && { addAllow: true }),
    ...(choice === "keep_branch" && { deliveryMode: "keep_branch" as const }),
    ...(truncated && { confirmTruncated: true }),
  };
}
