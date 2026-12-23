import type { AgentEvent } from "@kipivo/client/agent";
import { createCodex } from "./codex.js";
import { fail } from "./errors.js";
import { createHistory, promptLimit, type Exchange } from "./history.js";
import { createKipivo } from "./kipivo.js";
import { defaultModel, sourceKey, type ChatModel, type ModelSelection } from "./models.js";
import type { Transport } from "./transport.js";

export type ExternalKind = "codex" | "pi" | "acp";
export type AgentKind = "kipivo" | ExternalKind;
export type ChatAccess = Parameters<Transport["requestAccess"]>[0];
export type Receive = (event: AgentEvent) => void;
export type Turn = { finished: Promise<void>; stop(): Promise<boolean> };
export type PromptImage = { type: "image"; data: string; mimeType: "image/jpeg" | "image/png" };
type TurnOptions = {
  access?: ChatAccess;
  selection?: ModelSelection;
  context?: string;
  image?: PromptImage;
};
export interface Provider {
  readonly stale?: boolean;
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
      const { createPi } = await import("./pi.js");
      return createPi(transport);
    }
    if (!acpAvailable) fail("ACP_UNAVAILABLE");
    const { createAcp } = await import("./acp.js");
    return createAcp(transport);
  }

  async function change<T>(update: () => Promise<T>) {
    if (active || changing) fail("CHAT_BUSY");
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

  function reset(
    next: AgentKind,
    mode: "keep" | "clear" | "choose",
    restored?: readonly Exchange[],
  ) {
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
      history = createHistory(restored);
      return folder;
    });
  }

  function switchSource(model: ChatModel) {
    return change(async () => {
      const source = sourceKey(model);
      if (current.source === source && !current.provider.stale) return;
      // Only Codex has an independent resume handle. Other sources share one
      // interactive slot and must receive a fresh transcript after being closed.
      const next =
        model.kind === "codex" && savedCodex
          ? savedCodex
          : { kind: model.kind, provider: await make(model.kind), seen: 0, source };
      try {
        await current.provider.close?.();
      } catch (reason) {
        if (current.provider.close) {
          current = { ...current, provider: await make(current.kind), seen: 0 };
        }
        throw reason;
      }
      if (current.kind === "codex") savedCodex = current;
      current = next;
    });
  }

  // Each assignment has a fresh provider, even when two roles use the same
  // model. Preserve the primary Codex handle. An interactive primary must give
  // up the native slot and will rebuild from completed exchanges on return.
  function assign(model: ChatModel) {
    return change(async () => {
      if (model.kind === "acp") fail("ACCESS_REQUIRED");
      const participant: Binding = {
        kind: model.kind,
        source: sourceKey(model),
        provider: await make(model.kind),
        seen: 0,
      };
      let owner = current;
      if (current.provider.close) {
        const replacement = await make(current.kind);
        try {
          await current.provider.close();
        } catch (reason) {
          current = { ...current, provider: replacement, seen: 0 };
          throw reason;
        }
        owner = { ...current, provider: replacement, seen: 0 };
      }
      current = participant;
      return () =>
        change(async () => {
          if (current !== participant) fail("CHAT_UNAVAILABLE");
          try {
            await participant.provider.close?.();
          } finally {
            current = owner;
          }
        });
    });
  }

  const requestAccess: Transport["requestAccess"] = (access, locale) => {
    return change(async () => {
      if (current.kind === "acp") fail("ACCESS_REQUIRED");
      // The interactive coding agents fix their tools at launch. Release the native slot before the dialog,
      // then rebuild from completed turns on the next send, even after cancellation.
      if (current.kind === "pi" || current.kind === "kipivo") {
        const provider = await make(current.kind);
        try {
          await current.provider.close?.();
        } finally {
          current = { ...current, provider, seen: 0 };
        }
      }
      return transport.requestAccess(access, locale);
    });
  };

  const sendMessage: Provider["send"] = (prompt, receive, options = {}) => {
    if (active || changing) fail("CHAT_BUSY");
    const { access = "readOnly", selection } = options;
    const { kind, provider, seen } = current;
    if (kind === "acp" && access !== "readOnly") fail("ACCESS_REQUIRED");
    const model = selection?.model ?? defaultModel(kind);
    const source = sourceKey(model);
    if (model.kind !== kind || (current.source && current.source !== source))
      fail("CHAT_UNAVAILABLE");
    const text = prompt.trim();
    if (!text || [...text].length > promptLimit) fail("INVALID_PROMPT");
    const context = history.begin(seen, text, options.context);
    if (
      options.image &&
      (kind !== "pi" ||
        !model.supportsImages ||
        options.image.data.length > 80_000 ||
        new TextEncoder().encode(
          JSON.stringify({ message: context.prompt, images: [options.image] }),
        ).length >
          128 * 1024 - 128)
    )
      fail("INVALID_PROMPT");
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
    if (active || changing) fail("CHAT_BUSY");
    if (!current.provider.compact) fail("CHAT_UNAVAILABLE");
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
    get needsRefresh() {
      return current.provider.stale === true;
    },
    assign,
    compact,
    requestAccess,
    sendMessage,
    switchSource,
    chooseFolder: () => reset(current.kind, "choose"),
    newChat: (clear = false, next = current.kind, restored?: readonly Exchange[]) =>
      reset(next, clear ? "clear" : "keep", restored),
    stopPrevious: transport.stopPrevious,
  };
}
