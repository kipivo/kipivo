import { z } from "zod";
import { id } from "./run";

export const usagePeriod = z.enum(["day", "week", "month"]);
export const usageDimension = z.enum(["bot", "model", "member"]);
export const usageRequest = z.object({
  workspaceId: id,
  period: usagePeriod.default("month"),
  dimension: usageDimension.default("bot"),
});
const count = z.number().int().nonnegative();
export const usageCounters = z.object({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  reasoning: count,
  sandboxSeconds: count,
  storageBytes: count,
  microcents: count,
});
const quota = z.object({ used: count, limit: count });
export const usageReport = z.object({
  totals: usageCounters,
  trend: z.array(usageCounters.extend({ date: z.iso.date() })),
  rows: z.array(usageCounters.extend({ key: z.string(), label: z.string() })),
  quota: z.object({ bots: quota, runs: quota, sandbox: quota }).nullable(),
});
export type UsagePeriod = z.infer<typeof usagePeriod>;
export type UsageDimension = z.infer<typeof usageDimension>;
