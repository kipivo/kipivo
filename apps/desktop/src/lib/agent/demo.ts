import type { AgentEvent } from "@kipivo/client/agent";
import { getClientLocale, i18n } from "@kipivo/i18n/desktop";
import { fail } from "./errors.js";

// Simulate only the public chat operations. No prompt, folder or event leaves this page.
export function createDemoAgent() {
  let folder: string | null = null;
  let sequence = 0;
  let active: { id: number; stop: () => void } | undefined;

  async function chooseFolder() {
    folder = folder === "demo-project" ? "demo-library" : "demo-project";
    return folder;
  }

  async function newChat(clearFolder = false) {
    if (clearFolder) folder = null;
    return folder;
  }

  function sendMessage(_prompt: string, receive: (event: AgentEvent) => void) {
    const channelId = ++sequence;
    const finished = new Promise<void>((resolve, reject) => {
      if (active) return reject("CHAT_BUSY");
      const timer = setTimeout(() => {
        active = undefined;
        const t = i18n.createTranslator(getClientLocale(), "app", {});
        receive({ type: "message", text: t("demoReply") });
        resolve();
      }, 1200);
      active = {
        id: channelId,
        stop() {
          clearTimeout(timer);
          active = undefined;
          reject("STOPPED");
        },
      };
      receive({ type: "working" });
    });
    return { finished, stop: () => stopReply(channelId) };
  }

  async function stopReply(channelId: number | null) {
    if (!active || (channelId !== null && channelId !== active.id)) return false;
    active.stop();
    return true;
  }

  return {
    choices: [],
    needsRefresh: false,
    assign: async () => async () => {},
    compact() {
      fail("CHAT_UNAVAILABLE");
    },
    requestAccess: async () => false,
    switchSource: async () => {},
    chooseFolder,
    newChat,
    sendMessage,
    stopPrevious: () => stopReply(null),
  };
}
