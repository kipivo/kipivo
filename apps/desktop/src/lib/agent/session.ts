import type { AgentEvent } from "@kipivo/client/agent";
import { createCodex } from "./codex.ts";
import type { ModelSelection } from "./models.ts";
import type { Transport } from "./transport.ts";

export type AgentKind = "codex" | "pi" | "acp";
export type CodexAccess = Parameters<Transport["requestAccess"]>[0];
export type Receive = (event: AgentEvent) => void;
export type Turn = { finished: Promise<void>; stop(): Promise<boolean> };
type TurnOptions = { access?: CodexAccess; selection?: ModelSelection };
export interface Provider {
  send(prompt: string, receive: Receive, options?: TurnOptions): Turn;
  close?(): Promise<void>;
}

export function createSession(transport: Transport, acpAvailable: boolean) {
  const choices: readonly AgentKind[] = acpAvailable ? ["codex", "pi", "acp"] : ["codex", "pi"];
  let kind: AgentKind = "codex";
  let provider = createCodex(transport);
  let active: Turn | undefined;
  let changing = false;

  async function make(next: AgentKind) {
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

  function reset(next: AgentKind, mode: "keep" | "clear" | "choose") {
    return change(async () => {
      const replacement = await make(next);
      let folder;
      if (mode === "choose") {
        folder = await transport.choose();
        if (folder === null) return null;
        // On confirmation the native picker already disconnected the old process.
      } else {
        await provider.close?.();
        folder = await transport.reset(mode === "clear");
      }
      kind = next;
      provider = replacement;
      return folder;
    });
  }

  const requestAccess: Transport["requestAccess"] = (access, locale) => {
    return change(() => {
      if (kind !== "codex") throw "ACCESS_REQUIRED";
      return transport.requestAccess(access, locale);
    });
  };

  const sendMessage: Provider["send"] = (prompt, receive, options = {}) => {
    if (active || changing) throw "CHAT_BUSY";
    const { access = "readOnly", selection } = options;
    if (kind !== "codex" && access !== "readOnly") throw "ACCESS_REQUIRED";
    if (selection && selection.model.kind !== kind) throw "CHAT_UNAVAILABLE";
    const text = prompt.trim();
    if (!text || [...text].length > 16_000) throw "INVALID_PROMPT";
    const turn = provider.send(text, receive, options);
    active = turn;
    return {
      finished: turn.finished.finally(() => {
        active = undefined;
      }),
      stop: () => (active === turn ? turn.stop() : Promise.resolve(false)),
    };
  };

  return {
    choices,
    requestAccess,
    sendMessage,
    chooseFolder: () => reset(kind, "choose"),
    newChat: (clear = false, next = kind) => reset(next, clear ? "clear" : "keep"),
    stopPrevious: transport.stopPrevious,
  };
}
