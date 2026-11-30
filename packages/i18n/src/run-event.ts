import { streamRunEvent, type RpcOutput } from "@kipivo/protocol";
import type { MessageKey } from "./copy";

export type RunEventCopy = {
  label?: MessageKey;
  detail?: string;
  output?: string;
  status?: string;
  check?: "passed" | "failed" | "timeout";
  category: "agent" | "thought" | "tool" | "file" | "check" | "system";
};

type RunEvent = RpcOutput["listEvents"][number];

export function describeRunEvent(event: RunEvent): RunEventCopy {
  const parsed = streamRunEvent.safeParse(event);
  if (parsed.success) {
    const { kind, payload } = parsed.data;
    const label = `event.${kind}` as const;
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
      if (text("status") === "waiting_for_usage_reset")
        return { label: "event.agent.waitingForReset", category: "system" };
      return { label: "event.agent.status", category: "system" };
    case "check.started":
    case "check.completed": {
      const status = text("status");
      return {
        label: `event.${kind}`,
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
        label: `event.${kind}`,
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
export function runTimelineCopy(events: readonly RunEvent[]): RunTimelineEntry[] {
  const entries: RunTimelineEntry[] = [];
  let lastSeq = 0;
  for (const event of events) {
    const copy = describeRunEvent(event);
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
