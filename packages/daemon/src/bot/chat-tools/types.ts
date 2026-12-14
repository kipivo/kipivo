import type { Locale } from "../chat-language/input.js";
import type { Tool } from "@earendil-works/pi-ai";
import type {
  BotAutomation,
  BotAutomationListItem,
  BotAutomationInput,
} from "@kipivo/protocol/domain";

export interface DraftOptions {
  allowPendingThread?: boolean;
  chatModelProfile?: string;
}

export interface BotChatAutomationPort {
  list(scope: { workspaceId: string; botId: string }): BotAutomationListItem[];
  create(input: BotAutomationInput, options?: DraftOptions): BotAutomation;
}

export interface BotChatToolContext {
  locale?: Locale;
  workspaceId: string;
  botId: string;
  threadId?: string;
  allowPendingThread?: boolean;
  allowScheduleCreate: boolean;
  automations?: BotChatAutomationPort;
  activeProfile?: () => string;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

type Args = Record<string, unknown>;
type ToolResult = { ok: boolean } & Record<string, unknown>;

export type DirectReply =
  | { kind: "answered" | "clarify"; answer: string }
  | { kind: "not_found"; location: string };

export type ShortcutOutcome =
  | DirectReply
  | { kind: "miss" }
  | { kind: "service_error"; answer: string };

export interface ChatTool {
  definition: Tool;
  guidance?: string;
  execute(args: Args, signal: AbortSignal): ToolResult | Promise<ToolResult>;
  direct?(args: Args, signal: AbortSignal, locale: Locale): Promise<DirectReply>;
}

// The model gets structured data; a deterministic shortcut renders the same
// result locally. Never parse a truncated model response back into an object.
export function defineChatTool<T extends ToolResult>(spec: {
  definition: Tool;
  guidance?: string;
  execute(args: Args, signal: AbortSignal): T | Promise<T>;
  render?(data: T, locale: Locale, args: Args): string | DirectReply;
  lookupKey?(args: Args): string;
}): ChatTool {
  // A catalog belongs to one turn only. Coalesce repeated provider calls,
  // including failures, without caching approvals, writes or session data.
  const lookups = new Map<string, Promise<T>>();
  async function execute(args: Args, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!spec.lookupKey) return spec.execute(args, signal);
    const key = spec.lookupKey(args);
    let pending = lookups.get(key);
    if (!pending) {
      pending = Promise.resolve(spec.execute(args, signal));
      lookups.set(key, pending);
    }
    const data = await pending;
    signal.throwIfAborted();
    return data;
  }
  const { render } = spec;
  return {
    definition: spec.definition,
    guidance: spec.guidance,
    execute,
    direct: render
      ? async (args, signal, locale) => {
          const data = await execute(args, signal);
          signal.throwIfAborted();
          const result = render(data, locale, args);
          return typeof result === "string" ? { kind: "answered", answer: result } : result;
        }
      : undefined,
  };
}
