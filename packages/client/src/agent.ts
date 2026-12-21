// Presentation events belong to the client, independent of IPC or a particular provider.
export type AgentEvent =
  | { type: "working" }
  | { type: "message"; text: string }
  | { type: "replace"; text: string }
  | { type: "delta"; text: string };
export type ChatMessage = { role: "user" | "assistant"; text: string };

export interface Conversation {
  messages: ChatMessage[];
  phase: "idle" | "waiting" | "working" | "stopping";
  error: string | null;
  pending?: ChatMessage[];
}

export const emptyChat: Conversation = { messages: [], phase: "idle", error: null };

type Action =
  | AgentEvent
  | { type: "send"; prompt: string }
  | { type: "stop" }
  | { type: "resume" }
  | { type: "done" }
  | { type: "failed"; reason: string }
  | { type: "reset" };

function append(
  messages: ChatMessage[],
  action: Exclude<AgentEvent, { type: "working" }>,
): ChatMessage[] {
  const last = messages.at(-1);
  if (action.type !== "message" && last?.role === "assistant") {
    const text = action.type === "replace" ? action.text : last.text + action.text;
    return [...messages.slice(0, -1), { role: "assistant", text }];
  }
  return [...messages, { role: "assistant", text: action.text }];
}

export function conversation(state: Conversation, action: Action): Conversation {
  if (state.phase === "idle") {
    if (action.type === "reset") return emptyChat;
    if (action.type !== "send" || !action.prompt.trim()) return state;
    return {
      phase: "waiting",
      messages: [...state.messages, { role: "user", text: action.prompt.trim() }],
      error: null,
    };
  }
  if (action.type === "resume" && state.phase !== "stopping") return state;
  if (action.type === "done" || action.type === "failed" || action.type === "resume") {
    const error = action.type === "failed" ? action.reason : null;
    return {
      phase: action.type === "resume" ? "waiting" : "idle",
      messages: state.pending && error !== "STOPPED" ? state.pending : state.messages,
      error,
    };
  }
  if (state.phase === "stopping") {
    // Stop is a request. The host may have completed before the channel delivered its last message.
    if (!("text" in action)) return state;
    return {
      ...state,
      pending: append(state.pending ?? state.messages, action),
    };
  }
  switch (action.type) {
    case "stop":
      return { ...state, phase: "stopping" };
    case "working":
      return { ...state, phase: "working" };
    case "delta":
    case "replace":
    case "message":
      return {
        ...state,
        phase: "waiting",
        messages: append(state.messages, action),
      };
    default:
      return state;
  }
}
