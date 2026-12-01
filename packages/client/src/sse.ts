import { id } from "@kipivo/protocol";
import type { createTransport } from "./transport";

export type Topic = `${"workspace" | "run"}:${string}`;
export interface SseFrame {
  event: string;
  data: string;
}

/** Reads dispatched SSE frames. A partial frame at EOF is discarded. */
export async function readEventStream(
  body: ReadableStream<Uint8Array>,
  onFrame: (frame: SseFrame) => void,
  signal?: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  let line = "";
  let skipLf = false;
  let event = "";
  let data: string[] = [];
  let dataSize = 0;
  const maxFrameSize = 64 * 1024;
  function finishLine() {
    if (!line) {
      if (data.length && !signal?.aborted)
        onFrame({ event: event || "message", data: data.join("\n") });
      event = "";
      data = [];
      dataSize = 0;
      return;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    if (field === "data") {
      dataSize += value.length + 1;
      if (dataSize > maxFrameSize) throw new Error("SSE frame exceeded the size limit");
      data.push(value);
    }
    line = "";
  }
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done || signal?.aborted) break;
      for (const char of decoder.decode(value, { stream: true })) {
        if (skipLf && char === "\n") {
          skipLf = false;
          continue;
        }
        skipLf = char === "\r";
        if (skipLf || char === "\n") finishLine();
        else {
          line += char;
          if (line.length > maxFrameSize) throw new Error("SSE line exceeded the size limit");
        }
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export interface SubscriptionOptions {
  topics: readonly Topic[];
  onInvalidate: (topic: Topic) => void;
  /** Called after the initial connection and each successful reconnect. */
  onConnect?: () => void;
  onDisconnect?: () => void;
  onError?: (error: unknown) => void;
  signal: AbortSignal;
  retry?: { initialMs: number; maxMs: number };
}

function wait(ms: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}

export async function subscribeToInvalidations(
  openStream: ReturnType<typeof createTransport>["openStream"],
  { topics, onInvalidate, onConnect, onDisconnect, onError, signal, retry }: SubscriptionOptions,
) {
  const allowed = new Set(topics);
  if (
    !allowed.size ||
    allowed.size > 32 ||
    [...allowed].some((topic) => {
      const [kind, value, ...extra] = topic.split(":");
      return (
        (kind !== "run" && kind !== "workspace") || extra.length || !id.safeParse(value).success
      );
    })
  )
    throw new RangeError("Expected 1–32 unique run or workspace topics with UUIDv7 IDs");

  const initialMs = Math.max(1, retry?.initialMs ?? 500);
  const maxMs = Math.max(initialMs, retry?.maxMs ?? 15_000);
  let delay = initialMs;
  while (!signal.aborted) {
    let connected = false;
    try {
      const response = await openStream([...allowed], signal);
      const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (!response.ok || !response.body || mediaType !== "text/event-stream") {
        await response.body?.cancel();
        throw new Error(`SSE connection failed (HTTP ${response.status})`);
      }
      if (signal.aborted) {
        await response.body.cancel();
        return;
      }
      connected = true;
      onConnect?.();
      const startedAt = Date.now();
      await readEventStream(
        response.body,
        ({ event, data }) => {
          if (event === "invalidate" && allowed.has(data as Topic)) {
            delay = initialMs;
            onInvalidate(data as Topic);
          }
        },
        signal,
      );
      if (Date.now() - startedAt >= maxMs) delay = initialMs;
    } catch (error) {
      if (!signal.aborted) onError?.(error);
    } finally {
      if (connected && !signal.aborted) onDisconnect?.();
    }
    await wait(delay, signal);
    delay = Math.min(delay * 2, maxMs);
  }
}
