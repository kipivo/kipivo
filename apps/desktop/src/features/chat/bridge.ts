import {
  Chat,
  events,
  type BulkDeleteConversationsInput,
  type BulkDeleteConversationsResult,
  type Conversation,
  type CreateInput,
  type ListInput,
  type ListResult,
  type RenameConversationInput,
  type ResolveToolApprovalInput,
  type Run,
  type RunEvent as GenRunEvent,
  type RunEventPage,
  type RunStatus,
  type SaveLocalAnswerEditInput,
  type SelectBranchInput,
  type SetConversationPinnedInput,
  type Snapshot,
  type StartRunInput as GenStartRunInput,
} from "../../mygo.gen";
import type {
  BranchSelectionMode,
  ConversationSnapshot,
  ConversationSummary,
  RunEvent,
  RunSummary,
  StartRunInput,
} from "./types";

export interface ConversationClient {
  acceptedRun?(conversationId: string, requestId: string): Promise<string>;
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
  renameConversation?(input: {
    conversationId: string;
    title: string;
  }): Promise<ConversationSummary>;
  setConversationPinned?(input: {
    conversationId: string;
    pinned: boolean;
  }): Promise<ConversationSummary>;
  bulkDeleteConversations?(input: {
    conversationIds: string[];
  }): Promise<BulkDeleteConversationsResult>;
  startRun(input: StartRunInput): Promise<string>;
  listRunEvents(runId: string, afterSeq: number): Promise<RunEvent[]>;
  readRunPage?(runId: string, afterSeq: number): Promise<RunEventPage>;
  subscribeRunEvents(runId: string, onEvent: (event: RunEvent) => void): () => void;
  cancelRun(runId: string): Promise<RunStatus>;
  resolveToolApproval(input: ResolveToolApprovalInput): Promise<void>;
}

export interface MyGoChatBindings {
  acceptedRun?(conversationId: string, requestId: string): Promise<string>;
  createConversation(input: CreateInput): Promise<Conversation>;
  listConversations(input: ListInput): Promise<ListResult>;
  getConversation(conversationId: string): Promise<Snapshot>;
  selectBranch(input: SelectBranchInput): Promise<Snapshot>;
  saveLocalAnswerEdit(input: SaveLocalAnswerEditInput): Promise<Snapshot>;
  deleteConversation(conversationId: string): Promise<void>;
  renameConversation?: (input: RenameConversationInput) => Promise<Conversation>;
  setConversationPinned?: (input: SetConversationPinnedInput) => Promise<Conversation>;
  bulkDeleteConversations?: (
    input: BulkDeleteConversationsInput,
  ) => Promise<BulkDeleteConversationsResult>;
  startRun(input: GenStartRunInput): Promise<string>;
  listRunEvents(runId: string, afterSeq: number): Promise<GenRunEvent[]>;
  readRunPage?(runId: string, afterSeq: number): Promise<RunEventPage>;
  cancelRun(runId: string): Promise<RunStatus>;
  resolveToolApproval?: (input: ResolveToolApprovalInput) => Promise<void>;
  onRunEvent?: (listener: (event: GenRunEvent) => void) => () => void;
}

function toRunSummary(run: Run): RunSummary {
  return {
    id: run.id,
    conversationId: run.conversationId,
    inputMessageId: run.inputMessageId,
    providerId: run.providerId,
    modelId: run.modelId,
    status: run.status,
    errorCode: run.errorCode ?? null,
    lastSeq: run.lastSeq,
    previousRunId: run.previousRunId ?? null,
  };
}

export function normalizeSnapshot(snapshot: Snapshot): ConversationSnapshot {
  return {
    id: snapshot.conversation.id,
    delegatedFrom: snapshot.delegatedFrom,
    botId: snapshot.conversation.botId,
    title: snapshot.conversation.title,
    pinnedAt: snapshot.conversation.pinnedAt ?? null,
    activeLeafMessageId: snapshot.conversation.activeLeafMessageId ?? null,
    selectionRevision: snapshot.conversation.selectionRevision,
    selectedPath: (snapshot.selectedPath ?? []).map((msg) => ({
      ...msg,
      parts: msg.parts ?? [],
    })),
    siblings: snapshot.siblings ?? [],
    activeRun: snapshot.activeRun ? toRunSummary(snapshot.activeRun) : null,
    unattachedTerminalRuns: snapshot.unattachedTerminalRuns?.map(toRunSummary),
    toolEvents: (snapshot.toolEvents ?? []).map((ev) => ({
      runId: ev.runId,
      seq: ev.seq,
      kind: ev.kind,
      payload: ev.payload,
      createdAt: ev.createdAt,
    })),
    cursorSeq: snapshot.cursorSeq,
  };
}

export function isNotFoundError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.includes("chat.conversation_not_found");
}

export function createMyGoConversationClient(
  bindings: MyGoChatBindings = Chat,
): ConversationClient {
  return {
    async createConversation(input = {}) {
      const created = await bindings.createConversation({
        botId: input.botId,
        title: input.title,
      });
      return {
        id: created.id,
        botId: created.botId,
        title: created.title,
        lastActivityAt: created.lastActivityAt,
      };
    },
    async listConversations(input = {}) {
      const result = await bindings.listConversations({
        cursor: input.cursor,
        limit: input.limit,
      });
      return {
        items: result.items ?? [],
        nextCursor: result.nextCursor,
      };
    },
    async getConversation(conversationId) {
      return normalizeSnapshot(await bindings.getConversation(conversationId));
    },
    async selectBranch(input) {
      return normalizeSnapshot(await bindings.selectBranch(input));
    },
    async saveLocalAnswerEdit(input) {
      return normalizeSnapshot(await bindings.saveLocalAnswerEdit(input));
    },
    deleteConversation(conversationId) {
      return bindings.deleteConversation(conversationId);
    },
    async renameConversation(input) {
      if (!bindings.renameConversation) {
        throw new Error("renameConversation is unavailable");
      }
      const updated = await bindings.renameConversation(input);
      return {
        id: updated.id,
        botId: updated.botId,
        title: updated.title,
        pinnedAt: updated.pinnedAt ?? null,
        lastActivityAt: updated.lastActivityAt,
      };
    },
    async setConversationPinned(input) {
      if (!bindings.setConversationPinned) {
        throw new Error("setConversationPinned is unavailable");
      }
      const updated = await bindings.setConversationPinned(input);
      return {
        id: updated.id,
        botId: updated.botId,
        title: updated.title,
        pinnedAt: updated.pinnedAt ?? null,
        lastActivityAt: updated.lastActivityAt,
      };
    },
    async bulkDeleteConversations(input) {
      if (!bindings.bulkDeleteConversations) {
        throw new Error("bulkDeleteConversations is unavailable");
      }
      return bindings.bulkDeleteConversations(input);
    },
    acceptedRun: bindings.acceptedRun,
    readRunPage: bindings.readRunPage,
    startRun(input) {
      return bindings.startRun(input);
    },
    async listRunEvents(runId, afterSeq) {
      const evs = await bindings.listRunEvents(runId, afterSeq);
      return (evs ?? []).map((ev) => ({
        runId: ev.runId,
        seq: ev.seq,
        kind: ev.kind,
        payload: ev.payload,
        createdAt: ev.createdAt,
      }));
    },
    subscribeRunEvents(runId, onEvent) {
      const subscribe = bindings.onRunEvent ?? ((fn) => events.chatRunEvent.on(fn));
      return subscribe((ev) => {
        if (ev.runId && ev.runId !== runId) return;
        onEvent({
          runId: ev.runId,
          seq: ev.seq,
          kind: ev.kind,
          payload: ev.payload,
          createdAt: ev.createdAt,
        });
      });
    },
    cancelRun(runId) {
      return bindings.cancelRun(runId);
    },
    resolveToolApproval(input) {
      if (!bindings.resolveToolApproval) {
        return Promise.reject(new Error("tool approval bridge unavailable"));
      }
      return bindings.resolveToolApproval(input);
    },
  };
}

// Task methods always resolve the current workspace through Chat's session gate.
export type TaskClient = Pick<
  typeof Chat,
  | "acceptedRun"
  | "listWorkspaceTasks"
  | "cancelWorkspaceTask"
  | "inspectTask"
  | "taskTrace"
  | "compareTaskAttempts"
  | "previewTaskRestore"
  | "restoreTaskPlan"
  | "planVersion"
  | "listTasks"
  | "getTask"
  | "readTaskArtifact"
  | "previewTaskResume"
  | "resumeTask"
  | "previewTaskReplay"
  | "replayTask"
>;
export const taskClient: TaskClient = Chat;
