import { z } from "zod";
import { issueSettings } from "./issues";
import { id } from "./run";

export const webhookProvider = z.enum(["github", "sentry", "generic", "linear", "jira"]);
export const webhookDeliveryStatus = z.enum(["accepted", "ignored", "failed"]);
const eventName = z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/);
export const webhookFilter = z.strictObject({ events: z.array(eventName).max(20) });
export const webhookSettings = z.strictObject({
  eventFilter: webhookFilter,
  promptTemplate: z
    .string()
    .trim()
    .min(1)
    .max(8_000)
    .refine((text) => !text.includes("\0")),
  enabled: z.boolean(),
});
export const webhookTrigger = webhookSettings.extend({
  id,
  botId: id,
  provider: webhookProvider,
  secretHint: z.string(),
  issues: issueSettings.optional(),
  url: z.url(),
});
export const webhookDelivery = z.strictObject({
  id,
  deliveryId: z.string(),
  status: webhookDeliveryStatus,
  runId: id.nullable(),
  receivedAt: z.iso.datetime(),
});
