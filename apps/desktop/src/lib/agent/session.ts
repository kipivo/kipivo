import type { AgentEvent } from "@kipivo/client/agent";
import { createCodex } from "./codex.ts";
import type { Transport } from "./transport.ts";

export type AgentKind = "codex" | "pi" | "acp";
export type Receive = (event: AgentEvent) => void;
export type Turn = { finished: Promise<void>; stop(): Promise<boolean> };
export interface Provider {
  send(prompt: string, receive: Receive): Turn;
  close?(): Promise<void>;
}

export function createSession(transport: Transport, acpAvailable: boolean) {
  const choices: readonly AgentKind[] = acpAvailable ? ["codex", "pi", "acp"] : ["codex", "pi"];
  let kind: AgentKind = "codex";
  let provider = createCodex(transport);
  let active: Turn | undefined;
  let resetting = false;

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

  async function reset(next: AgentKind, mode: "keep" | "clear" | "choose") {
    if (active || resetting) throw "CHAT_BUSY";
    resetting = true;
    try {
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
    } finally {
      resetting = false;
    }
  }

  const sendMessage: Provider["send"] = (prompt, receive) => {
    if (active || resetting) throw "CHAT_BUSY";
    const text = prompt.trim();
    if (!text || [...text].length > 16_000) throw "INVALID_PROMPT";
    const turn = provider.send(text, receive);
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
    sendMessage,
    chooseFolder: () => reset(kind, "choose"),
    newChat: (clear = false, next = kind) => reset(next, clear ? "clear" : "keep"),
    stopPrevious: transport.stopPrevious,
  };
}
