import { streamRunEvent, type RpcOutput } from "@kipivo/protocol";
import {
  eventAgentMessage,
  eventAgentStatus,
  eventAgentThought,
  eventAgentWaitingForReset,
  eventCheckCompleted,
  eventCheckStarted,
  eventExecutorCompleted,
  eventExecutorStarted,
  eventFileChanged,
  eventToolCompleted,
  eventToolStarted,
} from "../generated/messages.js";
import { getLocale, type Locale } from "./runtime";

const eventLabels = {
  "agent.message": eventAgentMessage,
  "agent.thought": eventAgentThought,
  "tool.started": eventToolStarted,
  "tool.completed": eventToolCompleted,
  "file.changed": eventFileChanged,
  "check.started": eventCheckStarted,
  "check.completed": eventCheckCompleted,
  "executor.started": eventExecutorStarted,
  "executor.completed": eventExecutorCompleted,
} as const;

export type RunEventCopy = {
  label?: string;
  detail?: string;
  output?: string;
  status?: string;
  check?: "passed" | "failed" | "timeout";
  category: "agent" | "thought" | "tool" | "file" | "check" | "system";
};

type RunEvent = RpcOutput["listEvents"][number];

export function describeRunEvent(event: RunEvent, locale: Locale = getLocale()): RunEventCopy {
  const parsed = streamRunEvent.safeParse(event);
  if (parsed.success) {
    const { kind, payload } = parsed.data;
    const label = eventLabels[kind]({}, { locale });
    switch (kind) {
      case "agent.message":
      case "agent.thought":
        return {
          label,
          output: payload.text,
          category: kind === "agent.thought" ? "thought" : "agent",
        };
      case "tool.started":
      case "tool.completed":
        return {
          label,
          detail: payload.title || payload.toolCallId,
          status: payload.status,
          output: payload.detail,
          category: "tool",
        };
      case "file.changed":
        return { label, detail: payload.path, status: payload.operation, category: "file" };
    }
  }
  const { kind, payload } = event;
  const fields: Record<string, unknown> | undefined =
    payload && typeof payload === "object" && !Array.isArray(payload) ? payload : undefined;
  const text = (key: string) => {
    const value = fields?.[key];
    return typeof value === "string" ? value : undefined;
  };
  switch (kind) {
    case "agent.status":
      return {
        label: (text("status") === "waiting_for_usage_reset"
          ? eventAgentWaitingForReset
          : eventAgentStatus)({}, { locale }),
        category: "system",
      };
    case "check.started":
    case "check.completed": {
      const status = text("status");
      return {
        label: eventLabels[kind]({}, { locale }),
        detail: text("name"),
        category: "check",
        check:
          status === "passed" || status === "failed" || status === "timeout" ? status : undefined,
        output: text("output") ?? text("message"),
      };
    }
    case "executor.started":
    case "executor.completed":
      return {
        label: eventLabels[kind]({}, { locale }),
        detail: text("executor"),
        output: text("summary"),
        category: "system",
      };
    default:
      return {
        output:
          typeof payload === "string"
            ? payload
            : payload === null
              ? undefined
              : JSON.stringify(payload),
        category: "system",
      };
  }
}

export type RunTimelineEntry = RunEventCopy & { seq: number; kind: string };

/** ACP text chunks can split words. Join consecutive chunks of the same kind. */
export function runTimelineCopy(
  events: readonly RunEvent[],
  locale: Locale = getLocale(),
): RunTimelineEntry[] {
  const entries: RunTimelineEntry[] = [];
  let lastSeq = 0;
  for (const event of events) {
    const copy = describeRunEvent(event, locale);
    const previous = entries.at(-1);
    if (
      previous &&
      previous.kind === event.kind &&
      event.seq === lastSeq + 1 &&
      (copy.category === "agent" || copy.category === "thought") &&
      previous.category === copy.category
    ) {
      previous.output = (previous.output ?? "") + (copy.output ?? "");
    } else {
      entries.push({ ...copy, seq: event.seq, kind: event.kind });
    }
    lastSeq = event.seq;
  }
  return entries;
}
