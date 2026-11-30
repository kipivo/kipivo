import { z } from "zod";
import { approvalMode } from "./bot";
import { id, label, modelName } from "./run";

const spendingLimit = z.number().int().min(0).max(10_000_000);
export const thinkingLevel = z.enum(["off", "low", "medium", "high"]);
export const preferenceFields = z.strictObject({
  credentialId: id.nullable(),
  defaultModel: modelName.nullable(),
  defaultThinkingLevel: thinkingLevel.nullable(),
  defaultApprovalMode: approvalMode.nullable(),
  dailySpendLimitCents: spendingLimit.nullable(),
  monthlySpendLimitCents: spendingLimit.nullable(),
});
export const workspacePreferenceFields = preferenceFields.omit({ monthlySpendLimitCents: true });
const providerRates = z.strictObject({
  inputCentsPerMillion: spendingLimit,
  outputCentsPerMillion: spendingLimit,
});
export const credentialProvider = z.enum(["openai", "openai_compatible", "anthropic"]);
const providerFields = providerRates.extend({
  provider: credentialProvider,
  label,
  baseUrl: z.url().max(2048).nullable(),
});
export const providerCredential = providerFields.extend({ id, keyHint: z.string() });
export const saveProviderCredential = providerFields.extend({
  apiKey: z
    .string()
    .min(8)
    .max(2048)
    .regex(/^[\x21-\x7e]+$/),
});
export const usageSummary = z.strictObject({
  todayCents: z.number().nonnegative(),
  monthCents: z.number().nonnegative(),
  workspaceTodayCents: z.number().nonnegative(),
  models: z.array(
    z.strictObject({
      botId: id.nullable(),
      model: z.string(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      estimatedCents: z.number(),
    }),
  ),
});
