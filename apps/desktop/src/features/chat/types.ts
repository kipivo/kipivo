/**
 * Client-side conversation & run contracts mirrored from Go internal/apperr,
 * internal/storage, internal/chat, and internal/agent.
 *
 * When Phase 1 MyGo bindings land in `src/mygo.gen.ts`, concrete adapters under
 * `features/chat/` implement `ChatGateway` using the generated client.
 */

export type AppErrorCode =
  | "RUN_BUSY"
  | "REQUEST_CONFLICT"
  | "STALE_SELECTION"
  | "UNSUPPORTED_CAPABILITY"
  | "CONTEXT_OVERFLOW"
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

export interface AppError {
  code: AppErrorCode;
  displayKey: string;
  suggestedAction?: string;
  runId?: string;
  requestId?: string;
  retryAfterMs?: number;
  details?: Record<string, unknown>;
}

export type MessageRole = "user" | "assistant" | "system";

export type CompletionState = "pending" | "complete" | "cancelled" | "failed" | "interrupted";

export interface MessagePart {
  messageId: string;
  ordinal: number;
  kind: "text";
  content: string;
}

export interface Message {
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

export type RunEventKind =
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

export interface SiblingInfo {
  messageId: string;
  siblingIds: string[];
  index: number;
}

export interface ConversationSnapshot {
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

export type RunIntentKind = "send" | "edit_send" | "regenerate";

export interface StartRunInput {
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

export interface ChatGateway {
  createConversation(input?: { botId?: string; title?: string }): Promise<ConversationSummary>;
  listConversations(input?: {
    cursor?: string;
    limit?: number;
  }): Promise<{ items: ConversationSummary[]; nextCursor?: string }>;
  getConversation(conversationId: string): Promise<ConversationSnapshot>;
  selectBranch(input: {
    conversationId: string;
    targetMessageId: string;
    mode: BranchSelectionMode;
    expectedRevision: number;
  }): Promise<ConversationSnapshot>;
  saveLocalAnswerEdit(input: {
    conversationId: string;
    messageId: string;
    content: string | null;
  }): Promise<ConversationSnapshot>;
  deleteConversation(conversationId: string): Promise<void>;
  startRun(input: StartRunInput): Promise<{ runId: string }>;
  watchRun(runId: string, afterSeq: number, onEvent: (event: RunEvent) => void): () => void;
  cancelRun(runId: string): Promise<{ status: RunStatus }>;
}
