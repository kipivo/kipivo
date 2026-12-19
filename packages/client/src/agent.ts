/** Public events emitted by crates/agent. Native thread IDs stay in the host. */
export type AgentEvent = { type: "working" } | { type: "message"; text: string };
export type ChatMessage = { role: "user" | "assistant"; text: string };

export interface Conversation {
  messages: ChatMessage[];
  phase: "idle" | "waiting" | "working" | "stopping";
  error: string | null;
}

export const emptyChat: Conversation = { messages: [], phase: "idle", error: null };

type Action =
  | AgentEvent
  | { type: "send"; prompt: string }
  | { type: "stop" }
  | { type: "done" }
  | { type: "failed"; reason: string }
  | { type: "reset" };

export function conversation(state: Conversation, action: Action): Conversation {
  if (action.type === "failed") return { ...state, phase: "idle", error: action.reason };
  if (action.type === "done") return { ...state, phase: "idle" };
  if (state.phase === "idle") {
    if (action.type === "reset") return emptyChat;
    if (action.type !== "send" || !action.prompt.trim()) return state;
    return {
      phase: "waiting",
      messages: [...state.messages, { role: "user", text: action.prompt.trim() }],
      error: null,
    };
  }
  if (state.phase === "stopping") return state;
  switch (action.type) {
    case "stop":
      return { ...state, phase: "stopping" };
    case "working":
      return { ...state, phase: "working" };
    case "message":
      return {
        ...state,
        phase: "waiting",
        messages: [...state.messages, { role: "assistant", text: action.text }],
      };
    default:
      return state;
  }
}
