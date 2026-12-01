import { and, desc, eq, lte } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { modelPricing } from "@kipivo/db/schema";

export type TokenUsage = {
  failed?: boolean;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
};

type TokenRates = Pick<
  typeof modelPricing.$inferSelect,
  "input" | "output" | "cacheRead" | "cacheWrite" | "reasoning"
>;

export function tokenCharge(usage: TokenUsage, rates: TokenRates) {
  const { input, output, cacheRead = 0, cacheWrite = 0, reasoning = 0 } = usage;
  const amount =
    (input - cacheRead - cacheWrite) * rates.input +
    cacheRead * rates.cacheRead +
    cacheWrite * rates.cacheWrite +
    (output - reasoning) * rates.output +
    reasoning * rates.reasoning;
  if (
    ![input, output, cacheRead, cacheWrite, reasoning].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    cacheRead + cacheWrite > input ||
    reasoning > output
  ) {
    throw new Error("Invalid metered token usage");
  }
  return amount;
}

export function maxTokenCharge(maxInput: number, maxOutput: number, rates: TokenRates) {
  return (
    maxInput * Math.max(rates.input, rates.cacheRead, rates.cacheWrite) +
    maxOutput * Math.max(rates.output, rates.reasoning)
  );
}

export async function currentModelPrice(db: Db | Tx, provider: string, model: string, now: Date) {
  const [price] = await db
    .select()
    .from(modelPricing)
    .where(
      and(
        eq(modelPricing.provider, provider),
        eq(modelPricing.model, model),
        lte(modelPricing.effectiveFrom, now),
      ),
    )
    .orderBy(desc(modelPricing.effectiveFrom))
    .limit(1);
  return price;
}
