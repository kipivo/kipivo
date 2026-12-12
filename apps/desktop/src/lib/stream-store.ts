export interface ToolCallCard {
  id: string;
  toolName: string;
  status: "running" | "done" | "error";
  argsPreview: string;
}

export const MAX_PTY_BUFFER_CHARS = 120_000;
export const MAX_MESSAGES_PER_RUN = 500;
export const MAX_TOOL_CARDS_PER_RUN = 60;
const SEQ_STORAGE_PREFIX = "kipivo.desktop.ws_seq.v1:";

/**
 * Appends terminal output into a bounded character ring buffer so long-running
 * PTY sessions never cause unbounded memory or DOM growth.
 */
export function appendBoundedPty(
  current: string,
  delta: string,
  maxChars = MAX_PTY_BUFFER_CHARS,
): string {
  if (!delta) return current;
  const combined = `${current}${delta}`;
  if (combined.length <= maxChars) return combined;
  return combined.slice(combined.length - maxChars);
}

/**
 * Extracts the target runId from a StreamChunk envelope or its streamId (`run:<id>`).
 */
export function resolveChunkRunId(
  chunk: { runId?: unknown; streamId?: unknown },
  fallbackRunId: string,
): string {
  if (typeof chunk.runId === "string" && chunk.runId.length > 0) {
    return chunk.runId;
  }
  if (typeof chunk.streamId === "string" && chunk.streamId.startsWith("run:")) {
    return chunk.streamId.slice("run:".length) || fallbackRunId;
  }
  return fallbackRunId;
}

/**
 * Extracts the target ptyId from a StreamChunk (`pty:<id>` or payload.ptyId).
 */
export function resolveChunkPtyId(
  chunk: { streamId?: unknown; payload?: Record<string, unknown> },
  fallbackPtyId: string,
): string {
  if (typeof chunk.payload?.ptyId === "string" && chunk.payload.ptyId.length > 0) {
    return chunk.payload.ptyId;
  }
  if (typeof chunk.streamId === "string" && chunk.streamId.startsWith("pty:")) {
    return chunk.streamId.slice("pty:".length) || fallbackPtyId;
  }
  return fallbackPtyId;
}

export function readPersistedWorkspaceSeq(workspaceId: string): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.localStorage.getItem(`${SEQ_STORAGE_PREFIX}${workspaceId}`);
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writePersistedWorkspaceSeq(workspaceId: string, seq: number): void {
  if (typeof window === "undefined") return;
  if (!Number.isFinite(seq) || seq < 0) return;
  try {
    window.localStorage.setItem(`${SEQ_STORAGE_PREFIX}${workspaceId}`, String(Math.floor(seq)));
  } catch {
    // Ignore storage quota errors
  }
}

export interface StreamBatchPayload {
  tokenDeltasByRun: Map<string, string>;
  ptyDeltasById: Map<string, string>;
}

/**
 * Coalesces high-frequency streaming token deltas and PTY bytes into periodic
 * batched commits (~40ms) instead of triggering a React re-render per token.
 */
export function createStreamBatcher(onFlush: (batch: StreamBatchPayload) => void, intervalMs = 40) {
  let tokenDeltasByRun = new Map<string, string>();
  let ptyDeltasById = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (tokenDeltasByRun.size === 0 && ptyDeltasById.size === 0) return;
    const payload: StreamBatchPayload = { tokenDeltasByRun, ptyDeltasById };
    tokenDeltasByRun = new Map();
    ptyDeltasById = new Map();
    onFlush(payload);
  };

  const schedule = () => {
    if (timer !== null) return;
    timer = setTimeout(flush, intervalMs);
  };

  return {
    pushToken(runId: string, delta: string) {
      if (!delta) return;
      tokenDeltasByRun.set(runId, `${tokenDeltasByRun.get(runId) ?? ""}${delta}`);
      schedule();
    },
    pushPty(ptyId: string, data: string) {
      if (!data) return;
      ptyDeltasById.set(ptyId, `${ptyDeltasById.get(ptyId) ?? ""}${data}`);
      schedule();
    },
    flush,
    dispose() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      tokenDeltasByRun.clear();
      ptyDeltasById.clear();
    },
  };
}
