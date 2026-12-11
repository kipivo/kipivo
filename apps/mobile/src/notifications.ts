import { EntityIdSchema, type RunStatus } from "@kipivo/protocol/domain";
import { z } from "zod";

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  "prompt",
  "diff",
  "code",
  "source",
  "stdout",
  "stderr",
  "command",
  "body",
  "content",
  "transcript",
]);

/**
 * Strict content-free push notification payload (ADR-001):
 * Cloud push relays ONLY opaque routing IDs — never prompts, diffs, commands, or source code.
 */
export const ContentFreePushPayloadSchema = z
  .object({
    kind: z.enum(["approval.requested", "run.completed", "run.failed", "goal.attention"]),
    workspaceId: EntityIdSchema,
    taskId: EntityIdSchema.optional(),
    runId: EntityIdSchema.optional(),
    approvalId: EntityIdSchema.optional(),
    sentAt: z.string().min(1),
  })
  .strict();

export type ContentFreePushPayload = z.infer<typeof ContentFreePushPayloadSchema>;

export type MobileDeepLinkRoute =
  | { screen: "approval"; workspaceId: string; approvalId: string }
  | { screen: "run"; workspaceId: string; runId: string }
  | { screen: "task"; workspaceId: string; taskId: string }
  | { screen: "inbox"; workspaceId: string };

export function parseContentFreePushPayload(raw: unknown): ContentFreePushPayload {
  if (raw && typeof raw === "object") {
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      if (FORBIDDEN_PLAINTEXT_KEYS.has(key.toLowerCase())) {
        throw new Error(`Push payload violated zero-content policy: forbidden field "${key}"`);
      }
    }
  }
  return ContentFreePushPayloadSchema.parse(raw);
}

export function routeFromPushPayload(payload: ContentFreePushPayload): MobileDeepLinkRoute {
  if (payload.approvalId) {
    return {
      screen: "approval",
      workspaceId: payload.workspaceId,
      approvalId: payload.approvalId,
    };
  }
  if (payload.runId) {
    return {
      screen: "run",
      workspaceId: payload.workspaceId,
      runId: payload.runId,
    };
  }
  if (payload.taskId) {
    return {
      screen: "task",
      workspaceId: payload.workspaceId,
      taskId: payload.taskId,
    };
  }
  return {
    screen: "inbox",
    workspaceId: payload.workspaceId,
  };
}

export function buildMobileDeepLinkUri(route: MobileDeepLinkRoute): string {
  switch (route.screen) {
    case "approval":
      return `kipivo://workspace/${encodeURIComponent(route.workspaceId)}/approval/${encodeURIComponent(route.approvalId)}`;
    case "run":
      return `kipivo://workspace/${encodeURIComponent(route.workspaceId)}/run/${encodeURIComponent(route.runId)}`;
    case "task":
      return `kipivo://workspace/${encodeURIComponent(route.workspaceId)}/task/${encodeURIComponent(route.taskId)}`;
    case "inbox":
      return `kipivo://workspace/${encodeURIComponent(route.workspaceId)}/inbox`;
  }
}

export interface LiveActivityProjection {
  activityId: string;
  hostLabel: string;
  workspaceId: string;
  runStatus: RunStatus;
  pendingApprovalCount: number;
  elapsedSeconds: number;
  deepLinkUri: string;
}

/**
 * Projects content-free status metadata for iOS Live Activities & Android Ongoing Notifications.
 */
export function buildLiveActivityProjection(input: {
  hostLabel: string;
  workspaceId: string;
  runId: string;
  runStatus: RunStatus;
  pendingApprovalCount: number;
  startedAtMs: number;
  nowMs?: number;
}): LiveActivityProjection {
  const now = input.nowMs ?? Date.now();
  const elapsedSeconds = Math.max(0, Math.floor((now - input.startedAtMs) / 1000));
  return {
    activityId: `la_${input.runId}`,
    hostLabel: input.hostLabel,
    workspaceId: input.workspaceId,
    runStatus: input.runStatus,
    pendingApprovalCount: input.pendingApprovalCount,
    elapsedSeconds,
    deepLinkUri: buildMobileDeepLinkUri({
      screen: "run",
      workspaceId: input.workspaceId,
      runId: input.runId,
    }),
  };
}
