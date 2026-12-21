import type { AgentEvent } from "@kipivo/client/agent";
import { createCodex } from "./codex.ts";
import { createHistory, promptLimit } from "./history.ts";
import { createKipivo } from "./kipivo.ts";
import { defaultModel, sourceKey, type ChatModel, type ModelSelection } from "./models.ts";
import type { Transport } from "./transport.ts";

export type ExternalKind = "codex" | "pi" | "acp";
export type AgentKind = "kipivo" | ExternalKind;
export type ChatAccess = Parameters<Transport["requestAccess"]>[0];
export type Receive = (event: AgentEvent) => void;
export type Turn = { finished: Promise<void>; stop(): Promise<boolean> };
type TurnOptions = { access?: ChatAccess; selection?: ModelSelection };
export interface Provider {
  send(prompt: string, receive: Receive, options?: TurnOptions): Turn;
  compact?(receive: Receive): Turn;
  close?(): Promise<void>;
}

type Binding = { kind: AgentKind; provider: Provider; seen: number; source?: string };

export function createSession(transport: Transport, acpAvailable: boolean) {
  const choices: readonly ExternalKind[] = acpAvailable ? ["codex", "pi", "acp"] : ["codex", "pi"];
  let current: Binding = { kind: "codex", provider: createCodex(transport), seen: 0 };
  let savedCodex: Binding | undefined;
  let history = createHistory();
  let active: Turn | undefined;
  let changing = false;

  async function make(next: AgentKind) {
    if (next === "kipivo") return createKipivo(transport);
    if (next === "codex") return createCodex(transport);
    if (next === "pi") {
      const { createPi } = await import("./pi.ts");
      return createPi(transport);
    }
    if (!acpAvailable) throw "ACP_UNAVAILABLE";
    const { createAcp } = await import("./acp.ts");
    return createAcp(transport);
  }

  async function change<T>(update: () => Promise<T>) {
    if (active || changing) throw "CHAT_BUSY";
    changing = true;
    try {
      return await update();
    } finally {
      changing = false;
    }
  }

  async function resetHost(clearFolder: boolean) {
    await current.provider.close?.();
    try {
      return await transport.reset(clearFolder);
    } catch (reason) {
      // The picker still shows the original source. If its process has already
      // closed, the next explicit send must restore its context from scratch.
      if (current.provider.close) {
        current = { ...current, provider: await make(current.kind), seen: 0 };
      }
      throw reason;
    }
  }

  function reset(next: AgentKind, mode: "keep" | "clear" | "choose") {
    return change(async () => {
      const replacement = await make(next);
      let folder;
      if (mode === "choose") {
        folder = await transport.choose();
        if (folder === null) return null;
        // On confirmation the native picker already disconnected the old process.
      } else {
        folder = await resetHost(mode === "clear");
      }
      current = { kind: next, provider: replacement, seen: 0 };
      savedCodex = undefined;
      history = createHistory();
      return folder;
    });
  }

  function switchSource(model: ChatModel) {
    return change(async () => {
      const source = sourceKey(model);
      if (current.source === source) return;
      // Only Codex has an independent resume handle. Other sources share one
      // interactive slot and must receive a fresh transcript after being closed.
      const next =
        model.kind === "codex" && savedCodex
          ? savedCodex
          : { kind: model.kind, provider: await make(model.kind), seen: 0, source };
      await current.provider.close?.();
      if (current.kind === "codex") savedCodex = current;
      current = next;
    });
  }

  const requestAccess: Transport["requestAccess"] = (access, locale) => {
    return change(async () => {
      if (current.kind === "acp") throw "ACCESS_REQUIRED";
      // The interactive coding agents fix their tools at launch. Release the native slot before the dialog,
      // then rebuild from completed turns on the next send, even after cancellation.
      if (current.kind === "pi" || current.kind === "kipivo") {
        const provider = await make(current.kind);
        await current.provider.close?.();
        current = { ...current, provider, seen: 0 };
      }
      return transport.requestAccess(access, locale);
    });
  };

  const sendMessage: Provider["send"] = (prompt, receive, options = {}) => {
    if (active || changing) throw "CHAT_BUSY";
    const { access = "readOnly", selection } = options;
    const { kind, provider, seen } = current;
    if (kind === "acp" && access !== "readOnly") throw "ACCESS_REQUIRED";
    const model = selection?.model ?? defaultModel(kind);
    const source = sourceKey(model);
    if (model.kind !== kind || (current.source && current.source !== source))
      throw "CHAT_UNAVAILABLE";
    const text = prompt.trim();
    if (!text || [...text].length > promptLimit) throw "INVALID_PROMPT";
    const context = history.begin(seen, text);
    current.source = source;
    const turn = provider.send(
      context.prompt,
      (event) => {
        context.receive(event);
        receive(event);
      },
      options,
    );
    active = turn;
    return {
      finished: turn.finished
        .then(() => {
          current.seen = context.commit();
        })
        .finally(() => {
          active = undefined;
        }),
      stop: () => (active === turn ? turn.stop() : Promise.resolve(false)),
    };
  };

  function compact(receive: Receive): Turn {
    if (active || changing) throw "CHAT_BUSY";
    if (!current.provider.compact) throw "CHAT_UNAVAILABLE";
    const turn = current.provider.compact(receive);
    active = turn;
    return {
      finished: turn.finished.finally(() => {
        active = undefined;
      }),
      stop: () => (active === turn ? turn.stop() : Promise.resolve(false)),
    };
  }

  return {
    choices,
    compact,
    requestAccess,
    sendMessage,
    switchSource,
    chooseFolder: () => reset(current.kind, "choose"),
    newChat: (clear = false, next = current.kind) => reset(next, clear ? "clear" : "keep"),
    stopPrevious: transport.stopPrevious,
  };
}
