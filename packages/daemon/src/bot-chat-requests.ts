import type { BotService } from "@kipivo/core";
import type { BotQuestion } from "@kipivo/protocol/domain";

type Request = Pick<BotQuestion, "workspaceId" | "botId" | "requestId">;
const key = (input: Request) => JSON.stringify([input.workspaceId, input.botId, input.requestId]);

// Each RPC surface has its own registry. A floating window cannot read or
// interrupt a main-window request, background job or task execution.
export class BotChatRequests {
  readonly #pending = new Map<string, { controller: AbortController; text: string }>();
  constructor(private readonly service: Pick<BotService, "ask">) {}

  progress(input: Request) {
    return this.#pending.get(key(input))?.text ?? null;
  }
  stop(input: Request) {
    const current = this.#pending.get(key(input));
    if (!current) return false;
    current.controller.abort();
    return true;
  }
  async ask(input: BotQuestion, preview = false) {
    const id = key(input);
    if (this.#pending.has(id)) throw new Error("BOT_BUSY");
    const current = { controller: new AbortController(), text: "" };
    this.#pending.set(id, current);
    try {
      return await this.service.ask(
        input,
        preview
          ? (text) => {
              current.text = text;
            }
          : undefined,
        current.controller.signal,
      );
    } finally {
      this.#pending.delete(id);
    }
  }
}
