import { taskClient } from "@kipivo/client/tasks";
import { desktopErrorCode } from "@kipivo/i18n/desktop";
import { Channel } from "@tauri-apps/api/core";
import {
  commands,
  type CatalogSource,
  type ChatAccess,
  type DialogLocale,
  type DevicePreferences_Deserialize,
  type ModelPreference_Deserialize,
  type Frame,
  type Inspect,
  type Launch,
  type ProviderAction,
} from "../chat.bindings.gen.js";
import { fail } from "./errors.js";

// Map generic process failures to provider-specific messages in the client.
export function processError(kind: Launch["kind"], reason: unknown) {
  const prefix = { codex: "CODEX", external: "ACP", pi: "PI", kipivo: "KIPIVO" } as const;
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

export function devicePreferences(migrate: boolean, values: DevicePreferences_Deserialize) {
  return commands.devicePreferences(migrate, values);
}

export function modelPreference(owner: string, selection: ModelPreference_Deserialize | null) {
  return commands.modelPreference(owner, selection);
}

export async function providerSettings(action: ProviderAction) {
  try {
    return await commands.providerSettings(action);
  } catch (error) {
    throw error === "PROCESS_FAILED" ? "KIPIVO_CONFIG" : processError("kipivo", error);
  }
}
export type ProviderInfo = Awaited<ReturnType<typeof providerSettings>>[number];
export type SaveProvider = Extract<ProviderAction, { type: "save" }>;

export const modelCatalog = (source: CatalogSource) => commands.modelCatalog(source);

export function backgroundClient(owner: string) {
  return taskClient(
    async (action) => JSON.parse(await commands.backgroundTasks(owner, action)) as unknown,
  );
}

export const workspace = {
  selected: () => commands.selectedProject(),
  reopen: (key: string) => commands.reopenProject(key),
  inspect: (key: string, action: Inspect) => commands.inspectProject(key, action),
  approve: (key: string, proposal: { patch: string; revision: string }, locale: DialogLocale) =>
    commands.approvePatch(key, proposal.patch, proposal.revision, locale),
  enter: (owner: string) => commands.newChat(true, owner),
  // Late writes from an unmounted window must always target their original owner.
  library: (owner: string) => ({
    load: () => commands.loadLibrary(owner),
    save: (revision: string, change: Parameters<typeof commands.saveLibrary>[2]) =>
      commands.saveLibrary(owner, revision, change),
  }),
};
export type Inspection = Awaited<ReturnType<typeof workspace.inspect>>;

// A provider can finish shutting down after a different workspace has replaced
// it. Check ownership at dispatch so its continuation cannot reset the new chat.
export function createTransport(current: () => boolean) {
  function host() {
    if (!current()) fail("STOPPED");
    return commands;
  }
  return {
    start: (...args: Parameters<typeof start>) => {
      host();
      return start(...args);
    },
    reset: (clearFolder: boolean) => host().newChat(clearFolder, null),
    choose: () => host().chooseFolder(),
    requestAccess: (access: ChatAccess, locale: DialogLocale) =>
      host().requestChatAccess(access, locale),
    stopPrevious: () => host().stopReply(null),
  };
}

export type Transport = ReturnType<typeof createTransport>;
