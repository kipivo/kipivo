import { z } from "zod";
import { approvalMode, botRuntimeMode } from "./bot";
import { executorName, id, label, prompt } from "./run";

export const searchKind = z.enum(["message", "task", "run", "memory"]);
export const searchInput = z.strictObject({
  workspaceId: id,
  q: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((q) => !q.includes("\0")),
  kinds: z.array(searchKind).max(4).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});
export const searchResult = z.strictObject({
  id,
  kind: searchKind,
  title: z.string(),
  excerpt: z.string(),
  matches: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().positive()])),
  targetPath: z.string().startsWith("/console/"),
});

export const notificationKind = z.enum([
  "approval_pending",
  "run_completed",
  "run_failed",
  "routine_report",
  "budget_alert",
]);
export const notification = z.strictObject({
  id,
  kind: notificationKind,
  title: z.string(),
  body: z.string(),
  targetPath: z.string().startsWith("/console/"),
  readAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
const quietTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const quietHours = z
  .strictObject({
    start: quietTime,
    end: quietTime,
    timezone: z
      .string()
      .min(1)
      .max(100)
      .refine((timezone) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: timezone });
          return !/^[+-]/.test(timezone);
        } catch {
          return false;
        }
      }),
  })
  .refine(({ start, end }) => start !== end);

export const snippetScope = z.enum(["personal", "workspace"]);
export const snippetFields = z.strictObject({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  title: label,
  template: prompt,
  scope: snippetScope,
});
export const snippet = snippetFields.extend({ id, workspaceId: id, createdAt: z.iso.datetime() });

export const botTemplate = z.strictObject({
  schemaVersion: z.literal(1),
  name: label,
  rolePrompt: prompt,
  runtimeMode: botRuntimeMode,
  defaultExecutor: executorName,
  approvalMode,
  skills: z.array(label).max(64),
});

const secretPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/gi,
  /\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[a-z]-[A-Za-z0-9-]{8,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{25,}|(?:kpr|kr|kipivo_runner|whsec|hf|npm|glpat)[_-][A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g,
  /(\b(?:[A-Z0-9]+[_-])*(?:api[_-]?key|(?:access|refresh|runner)[_-]?token|(?:client|webhook|credentials|auth)[_-]?secret|password)\b["']?\s*[:=]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;}\]]+)/gi,
  /([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi,
] as const;

export function redactExportText(value: string) {
  return secretPatterns.reduce(
    (text, pattern, index) =>
      text.replace(
        pattern,
        index === 3 ? "$1[REDACTED]" : index === 4 ? "$1[REDACTED]@" : "[REDACTED]",
      ),
    value,
  );
}

export function exportBotTemplate(config: Omit<z.input<typeof botTemplate>, "schemaVersion">) {
  return botTemplate.parse({
    schemaVersion: 1,
    name: redactExportText(config.name),
    rolePrompt: redactExportText(config.rolePrompt),
    runtimeMode: config.runtimeMode,
    defaultExecutor: redactExportText(config.defaultExecutor),
    approvalMode: config.approvalMode,
    skills: config.skills.map(redactExportText),
  });
}
