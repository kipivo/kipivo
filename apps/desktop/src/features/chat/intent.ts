import type { StartRunInput } from "./types";

export type NewIntent = Omit<StartRunInput, "clientRequestId">;
// scheduleTimezone is admission metadata. On a retry keep the original
// zone and routing path, even if capability discovery or the OS zone changed.
export function sameIntent(a: NewIntent, b: NewIntent) {
  return (
    a.conversationId === b.conversationId &&
    a.intent === b.intent &&
    a.targetMessageId === b.targetMessageId &&
    a.content?.trim() === b.content?.trim() &&
    a.providerId === b.providerId &&
    a.modelId === b.modelId &&
    a.webScope === b.webScope &&
    a.tokenLimit === b.tokenLimit &&
    JSON.stringify(a.work) === JSON.stringify(b.work)
  );
}
export function prepareIntent(
  existing: StartRunInput | undefined,
  input: NewIntent,
): StartRunInput {
  if (existing && sameIntent(existing, input)) return existing;
  return { ...input, clientRequestId: crypto.randomUUID() };
}
