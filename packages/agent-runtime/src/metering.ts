import type { BotLimitCode } from "@kipivo/protocol";

export type ModelRates = { inputCentsPerMillion: number; outputCentsPerMillion: number };
export type MeteredModel = {
  provider: string;
  model: string;
  maxInput: number;
  maxOutput: number;
  rates?: ModelRates;
};

export type TokenUsage = {
  failed?: boolean;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
};

export type UsageReservation = {
  settle(usage: TokenUsage): Promise<void>;
  release(): Promise<void>;
};

export function hasReportedUsage({ input, output }: TokenUsage) {
  return (
    Number.isInteger(input) &&
    Number.isInteger(output) &&
    input >= 0 &&
    output >= 0 &&
    input + output > 0
  );
}

export function toolLoopGuard(maxSteps = 12, maxRepeats = 2) {
  let steps = 0;
  const repeats = new Map<string, number>();
  function canonical(value: unknown, depth = 0): string {
    if (depth >= 16) return "[nested]";
    if (Array.isArray(value))
      return `[${value.map((item) => canonical(item, depth + 1)).join(",")}]`;
    if (value && typeof value === "object")
      return `{${Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`)
        .join(",")}}`;
    return JSON.stringify(value) ?? "null";
  }
  return (name: string, args: unknown): BotLimitCode | undefined => {
    if (++steps > maxSteps) return "loop_limit_reached";
    const normalized = canonical(args).slice(0, 16_384);
    const key = `${name}:${normalized}`;
    const occurrences = (repeats.get(key) ?? 0) + 1;
    repeats.set(key, occurrences);
    if (occurrences > maxRepeats) return "loop_limit_reached";
  };
}
