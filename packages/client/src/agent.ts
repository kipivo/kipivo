/** Public events emitted by crates/agent. Native thread IDs stay in the host. */
export type AgentEvent = { type: "working" } | { type: "message"; text: string };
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
      messages:
        state.pending && error !== "STOPPED"
          ? [...state.messages, ...state.pending]
          : state.messages,
      error,
    };
  }
  if (state.phase === "stopping") {
    // Stop is a request. The host may have completed before the channel delivered its last message.
    if (action.type !== "message") return state;
    return {
      ...state,
      pending: [...(state.pending ?? []), { role: "assistant", text: action.text }],
    };
  }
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
