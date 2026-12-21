import { desktopErrorCode } from "@kipivo/i18n/desktop";
import { Channel } from "@tauri-apps/api/core";
import {
  commands,
  type CatalogSource,
  type CodexAccess,
  type DialogLocale,
  type Frame,
  type Launch,
} from "../chat.bindings.gen.ts";

// Map generic process failures to provider-specific messages in the client.
export function processError(kind: Launch["kind"], reason: unknown) {
  const prefix = { codex: "CODEX", external: "ACP", pi: "PI" } as const;
  switch (reason) {
    case "PROCESS_UNAVAILABLE":
      return `${prefix[kind]}_UNAVAILABLE` as const;
    case "PROCESS_START_FAILED":
      return kind === "external" ? "ACP_UNAVAILABLE" : (`${prefix[kind]}_START_FAILED` as const);
    case "PROCESS_TIMEOUT":
      return `${prefix[kind]}_TIMEOUT` as const;
    case "PROCESS_FAILED":
      return `${prefix[kind]}_FAILED` as const;
    default:
      return desktopErrorCode(reason);
  }
}

// The channel ID addresses one process. It never serves as a conversation ID.
function start(launch: Launch, receive: (frame: Frame) => void) {
  const events = new Channel<Frame>();
  const id = events.id;
  let received = 0;
  let checkCount: (() => void) | undefined;
  events.onmessage = (frame) => {
    receive(frame);
    received++;
    checkCount?.();
  };
  async function deliver() {
    try {
      const sent = await commands.startAgent(launch, events);
      // A larger Tauri event may arrive after the command returns.
      if (received === sent) return;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject("REPLY_INCOMPLETE"), 10_000);
        checkCount = () => {
          if (received !== sent) return;
          clearTimeout(timer);
          resolve();
        };
      });
    } catch (reason) {
      throw processError(launch.kind, reason);
    } finally {
      events.onmessage = () => {};
    }
  }
  return {
    exited: deliver(),
    write: async (line: string) => {
      await commands.writeAgent(id, line);
    },
    stop: () => commands.stopReply(id),
  };
}

export const modelCatalog = (source: CatalogSource) => commands.modelCatalog(source);

export const transport = {
  start,
  reset: (clearFolder: boolean) => commands.newChat(clearFolder),
  choose: () => commands.chooseFolder(),
  requestAccess: (access: CodexAccess, locale: DialogLocale) =>
    commands.requestCodexAccess(access, locale),
  stopPrevious: () => commands.stopReply(null),
};

export type Transport = typeof transport;
