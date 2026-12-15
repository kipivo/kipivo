import { parsePayload } from "./tool-timeline";
import type { RunEvent } from "./types";

export function usageLabel(events: RunEvent[], runId: string) {
  const seen = new Set<number>();
  let input: number | undefined,
    output: number | undefined,
    partial = false,
    estimated = false;
  for (const event of events) {
    if (event.kind !== "run.usage" || event.runId !== runId || seen.has(event.seq)) continue;
    seen.add(event.seq);
    const u = parsePayload(event.payload);
    if (typeof u?.input === "number") input = (input ?? 0) + u.input;
    else partial = true;
    if (typeof u?.output === "number") output = (output ?? 0) + u.output;
    else partial = true;
    estimated ||= u?.estimated === true;
  }
  return input !== undefined || output !== undefined
    ? (estimated ? "估算 · " : "") +
        (partial ? "部分用量 · " : "") +
        "Token " +
        (input ?? "—") +
        " 入 / " +
        (output ?? "—") +
        " 出"
    : "";
}
