import { z } from "zod";

export const issueProvider = z.enum(["github", "linear", "jira"]);
const key = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9_.:/-]+$/);
export const issueSettings = z.strictObject({
  target: key,
  site: z.string().url().max(250).optional(),
  label: key,
  commentEnabled: z.boolean(),
  transition: key.optional(),
});
export const issueApiKey = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .regex(/^[\x21-\x7E]+$/);
