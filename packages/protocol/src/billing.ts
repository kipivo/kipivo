import { z } from "zod";

const amount = z.number().int().nonnegative();

export const billingOffer = z.strictObject({
  type: z.enum(["plan", "top_up"]),
  id: z.string().regex(/^[a-z0-9-]{1,24}$/),
});

export const billingOverview = z.discriminatedUnion("enabled", [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    plan: z.strictObject({
      code: z.enum(["free", "pro", "team"]),
      maxBots: amount,
      maxConcurrentRuns: amount,
      monthlyMicrocents: amount,
      maxFileBytes: amount,
      sandboxMinutes: amount,
      retentionDays: amount,
    }),
    usage: z.strictObject({ bots: amount, runs: amount, sandboxSeconds: amount }),
    credits: z.strictObject({ available: amount, refundDebt: amount }),
    canManage: z.boolean(),
    hasCustomer: z.boolean(),
    hasSubscription: z.boolean(),
    periodEnd: z.iso.datetime().nullable(),
    packs: z.array(z.strictObject({ id: z.string(), amountMinor: amount, microcents: amount })),
  }),
]);
