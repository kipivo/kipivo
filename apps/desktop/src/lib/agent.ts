import { Channel } from "@tauri-apps/api/core";
import { createDemoAgent } from "./agent/demo.ts";
import { commands, type Event as AgentEvent } from "./chat.bindings.gen.ts";
import { isDesktop, isDesktopWeb } from "./runtime.ts";

function chooseFolder() {
  return commands.chooseFolder();
}

function newChat(clearFolder = false) {
  return commands.newChat(clearFolder);
}

function sendMessage(prompt: string, receive: (event: AgentEvent) => void) {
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
    const sent = await commands.sendMessage(prompt, events);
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

function stopReply(channelId: number | null) {
  return commands.stopReply(channelId);
}

const nativeAgent = { chooseFolder, newChat, sendMessage, stopReply };
export type Turn = ReturnType<typeof sendMessage>;
export const agent: typeof nativeAgent | null = isDesktop
  ? nativeAgent
  : isDesktopWeb
    ? createDemoAgent()
    : null;
