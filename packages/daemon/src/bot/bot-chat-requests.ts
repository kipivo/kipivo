import type { BotService } from "@kipivo/core";
import type { BotQuestion } from "@kipivo/protocol/domain";

type Request = Pick<BotQuestion, "workspaceId" | "botId" | "requestId">;
const key = (input: Request) => JSON.stringify([input.workspaceId, input.botId, input.requestId]);

type Pending = {
  controller: AbortController;
  text: string;
  done: Promise<void>;
  readers: Set<() => void>;
};

// Each RPC surface has its own registry. A floating window cannot read or
// interrupt a main-window request, background job or task execution.
export class BotChatRequests {
  readonly #pending = new Map<string, Pending>();
  #closed = false;
  async close() {
    this.#closed = true;
    const requests = [...this.#pending.values()];
    for (const request of requests) request.controller.abort();
    await Promise.all(requests.map((request) => request.done));
  }
  constructor(private readonly service: Pick<BotService, "ask">) {}

  progress(input: Request & { afterLength?: number }) {
    const current = this.#pending.get(key(input));
    if (!current || current.controller.signal.aborted) return null;
    if (input.afterLength !== current.text.length || current.readers.size >= 4) return current.text;
    // Park the UDS read, not the model call. Bound abandoned reads and wake
    // the original subscriber even if the same request ID is retried.
    return new Promise<string | null>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        current.readers.delete(wake);
        resolve(
          current.controller.signal.aborted || this.#pending.get(key(input)) !== current
            ? null
            : current.text,
        );
      };
      const timer = setTimeout(wake, 2000);
      current.readers.add(wake);
    });
  }
  stop(input: Request) {
    const current = this.#pending.get(key(input));
    if (!current) return false;
    current.controller.abort();
    return true;
  }
  async ask(input: Parameters<BotService["ask"]>[0], preview = false) {
    if (this.#closed) throw new Error("BOT_CHAT_STOPPED");
    const id = key(input);
    if (this.#pending.has(id)) throw new Error("BOT_BUSY");
    const done = Promise.withResolvers<void>();
    const current: Pending = {
      controller: new AbortController(),
      text: "",
      done: done.promise,
      readers: new Set(),
    };
    const notify = () => {
      for (const wake of current.readers) wake();
    };
    current.controller.signal.addEventListener("abort", notify, { once: true });
    this.#pending.set(id, current);
    try {
      return await this.service.ask(
        input,
        preview
          ? (text) => {
              if (current.text === text) return;
              current.text = text;
              notify();
            }
          : undefined,
        current.controller.signal,
      );
    } finally {
      this.#pending.delete(id);
      notify();
      done.resolve();
    }
  }
}
