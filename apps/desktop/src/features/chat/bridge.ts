import { bridgeOperation } from "../../lib/bridge-operation";
import {
  Chat,
  events,
  type ComposerState,
  type CreateInput,
  type ListInput,
  type UpdateConversationInput,
  type ResolveToolApprovalInput,
  type Run,
  type RunEvent as GenRunEvent,
  type RunEventPage,
  type RunStatus,
  type Snapshot,
} from "../../mygo.gen";
import type {
  BranchSelectionMode,
  ConversationSnapshot,
  ConversationSummary,
  RunEvent,
  RunSummary,
  StartRunInput,
} from "./types";

interface OpenedConversation {
  snapshot: ConversationSnapshot;
  composer: ComposerState;
  summary: ConversationSummary;
}

// Clients need only the generated call signatures, not MyGo's cancellation helpers.
type Calls = {
  [K in keyof typeof Chat]: (...args: Parameters<(typeof Chat)[K]>) => ReturnType<(typeof Chat)[K]>;
};

export const chatClient = {
  query: bridgeOperation(Chat.query),
  invoke: bridgeOperation(Chat.invoke),
};

export interface ConversationClient {
  acceptedRun?(conversationId: string, requestId: string): Promise<string>;
  createConversation(input?: CreateInput): Promise<OpenedConversation>;
  openConversation(id: string): Promise<OpenedConversation>;
  subscribeConversationChanges(onChange: () => void): () => void;
  listConversations(
    input?: ListInput,
    signal?: AbortSignal,
  ): Promise<{ items: ConversationSummary[]; nextCursor?: string; pendingFiles?: number }>;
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
  updateConversation(input: UpdateConversationInput): Promise<ConversationSummary>;
  bulkDeleteConversations: Calls["bulkDeleteConversations"];
  startRun(input: StartRunInput): Promise<string>;
  readRunPage(runId: string, afterSeq: number): Promise<RunEventPage>;
  subscribeRunEvents(runId: string, onEvent: (event: RunEvent) => void): () => void;
  cancelRun(runId: string): Promise<RunStatus>;
  resolveToolApproval(input: ResolveToolApprovalInput): Promise<void>;
}

export type MyGoChatBindings = Pick<
  Calls,
  "query" | "invoke" | "bulkDeleteConversations" | "startRun" | "readRunPage"
> &
  Partial<Pick<Calls, "resolveToolApproval">> & {
    onRunEvent?: (listener: (event: GenRunEvent) => void) => () => void;
  };

function opened(value: Snapshot): OpenedConversation {
  if (!value.composer) throw new Error("Missing conversation composer state");
  const { id, botId, title, pinnedAt, lastActivityAt } = value.conversation;
  return {
    snapshot: normalizeSnapshot(value),
    composer: value.composer,
    summary: { id, botId, title, pinnedAt, lastActivityAt },
  };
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
    createdAt: run.createdAt,
    lastSeq: run.lastSeq,
    previousRunId: run.previousRunId ?? null,
  };
}

export function normalizeSnapshot(snapshot: Snapshot): ConversationSnapshot {
  return {
    id: snapshot.conversation.id,
    delegatedFrom: snapshot.delegatedFrom,
    scheduleProposalId: snapshot.scheduleProposalId,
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
    outputLimits: snapshot.outputLimits,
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

// Empty run IDs are workspace resets. Ordinary text and usage deltas are
// consumed by the run reader without reloading the conversation list.
const listChanges = new Set<GenRunEvent["kind"]>([
  "run.started",
  "approval.required",
  "tool.finished",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.interrupted",
]);

export function createMyGoConversationClient(
  bindings: MyGoChatBindings = Chat,
): ConversationClient {
  const invoke = bridgeOperation(bindings.invoke);
  const query = bridgeOperation(bindings.query);
  const subscribe = bindings.onRunEvent ?? ((fn) => events.chatRunEvent.on(fn));
  return {
    async createConversation(input = {}) {
      return opened(await invoke("conversation.create", input));
    },
    async openConversation(id) {
      return opened(await query("conversation.get", { conversationId: id, withComposer: true }));
    },
    subscribeConversationChanges(onChange) {
      return subscribe(({ runId, kind }) => {
        if (!runId || listChanges.has(kind)) onChange();
      });
    },
    async listConversations(input = {}, signal) {
      const result = await query("conversation.list", input, signal);
      return {
        items: result.items ?? [],
        nextCursor: result.nextCursor,
        pendingFiles: result.pendingFiles,
      };
    },
    async getConversation(conversationId) {
      return normalizeSnapshot(
        await query("conversation.get", { conversationId, withComposer: false }),
      );
    },
    async selectBranch(input) {
      return normalizeSnapshot(await invoke("branch.select", input));
    },
    async saveLocalAnswerEdit(input) {
      return normalizeSnapshot(await invoke("answer.edit", input));
    },
    async updateConversation(input) {
      const { id, botId, title, pinnedAt, lastActivityAt } = await invoke(
        "conversation.update",
        input,
      );
      return { id, botId, title, pinnedAt: pinnedAt ?? null, lastActivityAt };
    },
    bulkDeleteConversations: bindings.bulkDeleteConversations,
    acceptedRun(conversationId, clientRequestId) {
      return query("run.receipt", { conversationId, clientRequestId });
    },
    readRunPage: bindings.readRunPage,
    startRun(input) {
      return bindings.startRun(input);
    },
    subscribeRunEvents(runId, onEvent) {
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
      return invoke("run.cancel", { runId });
    },
    resolveToolApproval(input) {
      if (!bindings.resolveToolApproval) {
        return Promise.reject(new Error("tool approval bridge unavailable"));
      }
      return bindings.resolveToolApproval(input);
    },
  };
}
