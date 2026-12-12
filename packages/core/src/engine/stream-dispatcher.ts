import type { StreamChunk, WorkspaceEvent } from "@kipivo/protocol/client";
import type { ClockPort } from "../ports/index.js";

/**
 * Manages workspace event and workspace-scoped StreamChunk subscriptions with
 * monotonic per-stream sequence numbering.
 */
export class StreamDispatcher {
  readonly #clock: ClockPort;
  readonly #eventListeners = new Set<(event: WorkspaceEvent) => void>();
  readonly #streamListeners = new Set<(chunk: StreamChunk) => void>();
  readonly #streamSeq = new Map<string, number>();

  constructor(clock: ClockPort) {
    this.#clock = clock;
  }

  onWorkspaceEvent(listener: (event: WorkspaceEvent) => void): () => void {
    this.#eventListeners.add(listener);
    return () => this.#eventListeners.delete(listener);
  }

  onStreamChunk(listener: (chunk: StreamChunk) => void): () => void {
    this.#streamListeners.add(listener);
    return () => this.#streamListeners.delete(listener);
  }

  emitWorkspaceEvent(event: WorkspaceEvent): void {
    for (const listener of this.#eventListeners) {
      listener(event);
    }
  }

  emitStream(
    workspaceId: string,
    streamId: string,
    kind: StreamChunk["kind"],
    payload: unknown,
    runId?: string,
  ): void {
    const seq = (this.#streamSeq.get(streamId) ?? 0) + 1;
    this.#streamSeq.set(streamId, seq);
    const chunk: StreamChunk = {
      workspaceId,
      ...(runId ? { runId } : {}),
      streamId,
      streamSeq: seq,
      at: this.#clock.nowIso(),
      kind,
      payload,
    };
    for (const listener of this.#streamListeners) {
      listener(chunk);
    }
  }

  clear(): void {
    this.#eventListeners.clear();
    this.#streamListeners.clear();
  }
}
