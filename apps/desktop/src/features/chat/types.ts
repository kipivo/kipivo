/**
 * Client-side conversation & run contracts mirrored from Go internal/apperr,
 * internal/storage, internal/chat, and internal/agent.
 */

type AppErrorCode =
  | "RUN_BUSY"
  | "REQUEST_CONFLICT"
  | "STALE_SELECTION"
  | "UNSUPPORTED_CAPABILITY"
  | "CONTEXT_OVERFLOW"
  | "CONTEXT_CHANGED"
  | "INVALID_CREDENTIALS"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_TIMEOUT"
  | "TOOL_DENIED"
  | "APPROVAL_EXPIRED"
  | "STALE_APPROVAL"
  | "RUN_CANCELLED"
  | "RUN_INTERRUPTED"
  | "STORAGE_UNAVAILABLE";

type MessageRole = "user" | "assistant" | "system";

type CompletionState = "pending" | "complete" | "cancelled" | "failed" | "interrupted";

interface MessagePart {
  messageId: string;
  ordinal: number;
  kind: "text";
  content: string;
}

export interface Message {
  delegatedFrom?: string;
  id: string;
  conversationId: string;
  parentMessageId?: string | null;
  role: MessageRole;
  position: number;
  producingRunId?: string | null;
  completionState: CompletionState;
  lastSelectedChildId?: string | null;
  localEdit?: string | null;
  parts: MessagePart[];
  createdAt: string;
}

export type RunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "blocked"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

type RunEventKind =
  | "run.usage"
  | "run.started"
  | "message.appended"
  | "tool.requested"
  | "approval.required"
  | "tool.finished"
  | "run.completed"
  | "run.failed"
  | "run.cancelled"
  | "run.interrupted";

export interface RunSummary {
  id: string;
  conversationId: string;
  inputMessageId: string;
  providerId: string;
  modelId: string;
  status: RunStatus;
  errorCode?: AppErrorCode | null;
  lastSeq: number;
  previousRunId?: string | null;
}

export interface RunEvent {
  runId: string;
  seq: number;
  kind: RunEventKind;
  payload?: unknown;
  createdAt: string;
}

export interface ConversationSummary {
  activeStatus?: RunStatus;
  id: string;
  botId: string;
  title: string;
  pinnedAt?: string | null;
  lastActivityAt: string;
}

interface SiblingInfo {
  messageId: string;
  siblingIds: string[];
  index: number;
}

export interface ConversationSnapshot {
  delegatedFrom?: string;
  id: string;
  botId: string;
  title: string;
  pinnedAt?: string | null;
  activeLeafMessageId?: string | null;
  selectionRevision: number;
  selectedPath: Message[];
  siblings: SiblingInfo[];
  activeRun?: RunSummary | null;
  unattachedTerminalRuns?: RunSummary[];
  toolEvents?: RunEvent[];
  cursorSeq: number;
}

export type BranchSelectionMode = "restore_subtree" | "exact_endpoint";

type RunIntentKind = "send" | "edit_send" | "regenerate";

export interface StartRunInput {
  work?: import("../../mygo.gen").WorkOptions;
  tokenLimit?: number;
  webScope?: "search" | "web" | "";
  clientRequestId: string;
  conversationId: string;
  expectedRevision: number;
  intent: RunIntentKind;
  targetMessageId?: string;
  content?: string;
  providerId: string;
  modelId: string;
}
