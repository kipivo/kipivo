import type { KipivoClient } from "@kipivo/client";
import {
  applyApprovalEvent,
  createApprovalInbox,
  type ApprovalInboxState,
} from "@kipivo/features/approvals";
import {
  formatReviewCommentsForSteer,
  parseUnifiedDiff,
  type InlineReviewComment,
  type ParsedDiffFile,
} from "@kipivo/features/diff";
import type { SteerMode, WorkspaceEvent } from "@kipivo/protocol/client";
import type { Approval, ApprovalDecision, ApprovalScopeGrant } from "@kipivo/protocol/domain";

/**
 * Message contract between React Native shell and Expo DOM (`"use dom"`) virtualized diff WebView.
 */
export type MobileDiffDomMessage =
  | {
      type: "render_diff";
      runId: string;
      files: ParsedDiffFile[];
    }
  | {
      type: "select_line_range";
      file: string;
      lineStart: number;
      lineEnd: number;
      hunkHash: string;
    }
  | {
      type: "submit_comment";
      runId: string;
      file: string;
      lineStart: number;
      lineEnd: number;
      hunkHash: string;
      body: string;
      steerRun: boolean;
    };

export class MobileReviewController {
  readonly #client: KipivoClient;
  #inbox: ApprovalInboxState = createApprovalInbox();
  #parsedFiles: ParsedDiffFile[] = [];

  constructor(client: KipivoClient) {
    this.#client = client;
  }

  get pendingApprovals(): readonly Approval[] {
    return this.#inbox.pending;
  }

  get parsedDiffFiles(): readonly ParsedDiffFile[] {
    return this.#parsedFiles;
  }

  ingestWorkspaceEvents(events: readonly WorkspaceEvent[]): readonly Approval[] {
    for (const event of events) {
      this.#inbox = applyApprovalEvent(this.#inbox, event);
    }
    return this.#inbox.pending;
  }

  loadUnifiedDiff(runId: string, unifiedDiff: string): MobileDiffDomMessage {
    this.#parsedFiles = parseUnifiedDiff(unifiedDiff);
    return {
      type: "render_diff",
      runId,
      files: this.#parsedFiles,
    };
  }

  async respondToApproval(input: {
    workspaceId: string;
    approval: Approval;
    decision: ApprovalDecision;
    scopeGrant?: ApprovalScopeGrant;
    comment?: string;
  }) {
    return this.#client.sendCommand({
      workspaceId: input.workspaceId,
      expectedVersion: input.approval.version,
      body: {
        type: "approval.respond",
        approvalId: input.approval.id,
        decision: input.decision,
        digest: input.approval.digest,
        ...(input.scopeGrant ? { scopeGrant: input.scopeGrant } : {}),
        ...(input.comment ? { comment: input.comment } : {}),
      },
    });
  }

  async addLineComment(input: {
    workspaceId: string;
    runId: string;
    file: string;
    lineStart: number;
    lineEnd: number;
    hunkHash: string;
    body: string;
    steerRun?: boolean;
    steerMode?: SteerMode;
  }) {
    return this.#client.sendCommand({
      workspaceId: input.workspaceId,
      body: {
        type: "review.comment.add",
        runId: input.runId,
        file: input.file,
        lineStart: input.lineStart,
        lineEnd: input.lineEnd,
        hunkHash: input.hunkHash,
        body: input.body,
        ...(input.steerRun !== undefined ? { steerRun: input.steerRun } : {}),
        ...(input.steerMode ? { steerMode: input.steerMode } : {}),
      },
    });
  }

  async batchSteerFromComments(input: {
    workspaceId: string;
    runId: string;
    comments: readonly InlineReviewComment[];
    mode?: SteerMode;
  }) {
    const message = formatReviewCommentsForSteer(input.comments);
    if (!message) {
      throw new Error("Cannot steer run with empty review comments");
    }
    return this.#client.sendCommand({
      workspaceId: input.workspaceId,
      body: {
        type: "run.steer",
        runId: input.runId,
        message,
        mode: input.mode ?? "queue",
      },
    });
  }
}
