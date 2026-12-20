import type { AgentEvent } from "@kipivo/client/agent";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";

export const isDesktop = isTauri();

export function chooseFolder() {
  return invoke<string | null>("choose_folder");
}

export function newChat(clearFolder = false) {
  return isDesktop ? invoke<string | null>("new_chat", { clearFolder }) : Promise.resolve(null);
}

export function sendMessage(prompt: string, receive: (event: AgentEvent) => void) {
  const events = new Channel<AgentEvent>();
  return { channelId: events.id, finished: deliver(prompt, events, receive) };
}

async function deliver(
  prompt: string,
  events: Channel<AgentEvent>,
  receive: (event: AgentEvent) => void,
) {
  let received = 0;
  let checkCount: (() => void) | undefined;
  events.onmessage = (event) => {
    receive(event);
    received++;
    checkCount?.();
  };
  try {
    // A large payload can still be in transit when the command itself has returned.
    const sent = await invoke<number>("send_message", { prompt, events });
    if (received === sent) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject("REPLY_INCOMPLETE"), 10_000);
      checkCount = () => {
        if (received !== sent) return;
        clearTimeout(timer);
        resolve();
      };
    });
  } finally {
    // Discard delayed events from cancelled or failed turns, even during a subsequent turn.
    events.onmessage = () => {};
  }
}

export function stopReply(channelId: number | null) {
  return invoke<boolean>("stop_reply", { channelId });
}
