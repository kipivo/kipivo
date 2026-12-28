import type { Labels } from "../i18n/index.js";

export const assistantIds = ["project", "code", "docs"] as const;
export type AssistantId = (typeof assistantIds)[number];

export const assistantCopyKeys = {
  project: { label: "assistantProject", hint: "assistantProjectHint" },
  code: { label: "assistantCode", hint: "assistantCodeHint" },
  docs: { label: "assistantDocs", hint: "assistantDocsHint" },
} as const satisfies Record<AssistantId, { label: keyof Labels; hint: keyof Labels }>;

export function isAssistantId(value: string | null): value is AssistantId {
  return value !== null && assistantIds.includes(value as AssistantId);
}
