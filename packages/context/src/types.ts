import type { EntityIdSchema, IsoTimestampSchema } from "@kipivo/protocol/domain";
import { z } from "zod";

export type EntityId = z.infer<typeof EntityIdSchema>;
export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;

export type ConversationPurpose = "main" | "goal" | "task";

export interface ContextSkillEntry {
  name: string;
  description: string;
  scope: "project" | "global" | "builtin";
  sourcePath: string;
  contentDigest: string;
}

export interface ContextUserIdentity {
  displayName?: string;
  handle?: string;
  email?: string;
}

export interface GoalTaskItem {
  taskId: string;
  revision: number;
  worker: "human" | "agent";
  state: "open" | "in_progress" | "awaiting_confirmation" | "done" | "cancelled";
  title: string;
  description?: string;
  doneWhen: string[];
  blockedBy: string[];
  checkAt: string | null;
  dueAt: string | null;
  confirmationSummary?: string | null;
}

export interface GoalProgressEntry {
  progressId: string;
  recordedAt: string;
  summary: string;
  content?: string;
}

export interface GoalDefinition {
  goalId: string;
  revision: number;
  title: string;
  kind: "outcome" | "ongoing";
  state: "active" | "paused" | "completed" | "archived";
  domain: string | null;
  description: string | null;
  rules: string[];
  doneWhen: string[];
  createdAt: string;
}

export interface GoalContextInput {
  goal: GoalDefinition;
  tasks: GoalTaskItem[];
  progress: GoalProgressEntry[];
}

export interface GoalContextSnapshot {
  goalId: string;
  revision: number;
  definition: {
    title: string;
    kind: "outcome" | "ongoing";
    state: "active" | "paused" | "completed" | "archived";
    domain: string | null;
    description: string | null;
  };
  rules: string[];
  doneWhen: string[];
  tasks: GoalTaskItem[];
  progress: GoalProgressEntry[];
}

export type HistoryMessagePart =
  | { type: "text"; text: string }
  | { type: "tool_call"; name: string; argumentsSummary?: string }
  | { type: "tool_result"; name: string; isError: boolean; content?: string };

export interface HistoryRunRecord {
  runId: string;
  revision: number;
  createdAt: string;
  triggerKind: "human" | "event" | "session";
  triggerSummary: string;
  status: "succeeded" | "failed" | "cancelled" | "interrupted" | "unknown";
  messages: Array<{
    role: "user" | "assistant" | "system";
    parts: HistoryMessagePart[];
  }>;
}

export interface ContextBaseline {
  assistantName: string;
  userIdentityDigest: string;
  userMemoryDigest: string;
  agentMemoryDigest: string;
  projectMemoryDigest: string;
  skillCatalogDigest: string;
  goalSnapshot: GoalContextSnapshot | null;
  lastProgressReminderAt: string | null;
}

export interface ConversationContextInput {
  conversationId: string;
  purpose: ConversationPurpose;
  assistantName: string;
  workspaceDir: string;
  nowMs?: number;
  timezone?: string;
  userIdentity?: ContextUserIdentity;
  memory: {
    agentMd?: string;
    userMd?: string;
    memoryMd?: string;
    agentMdPath?: string;
    userMdPath?: string;
    memoryMdPath?: string;
  };
  skills: readonly ContextSkillEntry[];
  activeGoalsSummary?: ReadonlyArray<{
    goalId: string;
    title: string;
    shortDescription: string;
  }>;
  goalContext?: GoalContextInput;
  historyRuns?: readonly HistoryRunRecord[];
  /** Previous acknowledged baseline (null on new native session, compaction, or restart). */
  baseline: ContextBaseline | null;
  /** Current turn's user message (kept verbatim outside <system-reminder>). */
  userMessage?: string;
  /** Non-user event/source materials placed inside <system-reminder> with tag escaping. */
  incomingMaterials?: ReadonlyArray<{
    sourceLabel: string;
    body: string;
  }>;
  /** True when delivering a steer into an already running Harness turn. */
  isRunningSteer?: boolean;
  steeringNoticeSent?: boolean;
}

export interface CompiledConversationContext {
  /** Full prompt for a new native session, post-compaction, or restart. */
  instruction: string;
  /** Minimal delta prompt for an ongoing live native session. */
  continuation: string;
  /** Frozen baseline to persist ONLY after the Run succeeds. */
  nextBaseline: ContextBaseline;
  /** True if continuation had any host delta reminder prepended. */
  hasHostDelta: boolean;
  /** Stable key identifying session-level structural scope (never changes on Goal/memory edits). */
  continuationKey: string;
  /** Stage duration telemetry (counts only, never logs raw prompts/files). */
  timingsMs: {
    total: number;
    memoryDiff: number;
    goalDiff: number;
    historyRestore: number;
    assembly: number;
  };
}
