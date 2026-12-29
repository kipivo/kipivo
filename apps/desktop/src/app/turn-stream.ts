import type { Event, Exchange, TurnEvent } from "../bindings.gen.js";

type Handlers = {
  requestStop: (runId: string) => Promise<boolean>;
  requestSteer?: (runId: string, text: string) => Promise<boolean>;
  onUpdate: (event: Event) => void;
  onStopping: (stopping: boolean) => void;
  onError: (error: unknown) => void;
};

// One instance per submission. A stop can precede the first channel message,
// and its reply can arrive after another submission has already started.
export function createTurnStream(
  handlers: Handlers,
  frames: Pick<typeof globalThis, "requestAnimationFrame" | "cancelAnimationFrame"> = globalThis,
) {
  let id: string | undefined;
  let stopping = false;
  let closed = false;
  let frame: number | undefined;
  let buffered = "";
  let first = true;

  function cancelFrame() {
    if (frame !== undefined) frames.cancelAnimationFrame(frame);
    frame = undefined;
  }

  function flush() {
    cancelFrame();
    if (closed || !buffered) return;
    const text = buffered;
    buffered = "";
    handlers.onUpdate({ type: "delta", text });
  }

  function update(event: Event) {
    if (event.type !== "delta") {
      flush();
      handlers.onUpdate(event);
      return;
    }
    if (!event.text) return;
    // A covered WebView may suspend frames. Show the first token immediately.
    if (first) {
      first = false;
      handlers.onUpdate(event);
      return;
    }
    buffered += event.text;
    if (frame === undefined) {
      frame = frames.requestAnimationFrame(() => {
        frame = undefined;
        flush();
      });
    }
  }

  async function sendStop(runId: string) {
    try {
      if (await handlers.requestStop(runId)) return;
    } catch (error) {
      if (!closed) handlers.onError(error);
    }
    if (closed) return;
    stopping = false;
    handlers.onStopping(false);
  }

  return {
    receive({ runId, ...event }: TurnEvent) {
      if (closed || !runId) return;
      if (event.type === "started") {
        if (id) return;
        id = runId;
        if (stopping) void sendStop(id);
      } else if (runId === id) {
        update(event);
      }
    },
    stop() {
      if (closed || stopping) return;
      stopping = true;
      handlers.onStopping(true);
      if (id) return sendStop(id);
    },
    async steer(text: string) {
      if (closed || stopping || !id || !handlers.requestSteer) return false;
      try {
        return await handlers.requestSteer(id, text);
      } catch (error) {
        if (!closed) handlers.onError(error);
        return false;
      }
    },
    finish() {
      flush();
      closed = true;
    },
    // Detaching a chat must discard pending text even if its request has
    // already completed and its finally block will run on the next microtask.
    close() {
      closed = true;
      cancelFrame();
      buffered = "";
    },
  };
}

export type Pending = Exchange & { compacting?: boolean };

export function updatePending(previous: Pending, event: Event): Pending {
  switch (event.type) {
    case "delta":
      return { ...previous, answer: previous.answer + (event.text ?? ""), compacting: false };
    case "replace":
      return { ...previous, answer: event.text ?? "" };
    case "working":
    case "compacting":
      return { ...previous, compacting: event.type === "compacting" };
    case "change":
      return { ...previous, steps: [...previous.steps, event] };
    case "step": {
      const steps = previous.steps.slice();
      const position = steps.findIndex((v) => v.sequence === event.sequence);
      if (position < 0) steps.push(event);
      else steps[position] = event;
      return { ...previous, steps };
    }
    default:
      return previous;
  }
}
