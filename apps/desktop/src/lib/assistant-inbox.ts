import type { AssistantEvent } from "@kipivo/protocol/domain";

// Window-local invalidations only. Each component rereads data through its own account client.
export const assistantUpdates = new EventTarget();

export const assistantViews = ["inbox", "attention", "later", "history"] as const;
export type AssistantView = (typeof assistantViews)[number];
export function snoozed(event: AssistantEvent, now: number) {
  return !event.read && !!event.remindAt && Date.parse(event.remindAt) > now;
}
export function reminderOptions(event: AssistantEvent, now: number) {
  if (event.read || event.via === "pending" || event.kind === "approval") return [];
  return ([15, 60, 240] as const).filter(
    (minutes) => now + minutes * 60000 < Date.parse(event.at) + 86400000,
  );
}
export function assistantInbox(
  events: AssistantEvent[],
  view: AssistantView,
  query: string,
  now: number,
  focus?: string,
) {
  const term = query.trim().normalize("NFKC").toLowerCase();
  const inbox = events.filter((e) => !e.read && !snoozed(e, now));
  const byView = {
    inbox,
    attention: inbox.filter((e) => e.decision === "ask_human" || e.kind === "approval"),
    later: events.filter((e) => snoozed(e, now)),
    history: events.filter((e) => e.read),
  };
  const rank = (e: AssistantEvent) =>
    e.id === focus ? 0 : e.kind === "approval" ? 1 : e.decision === "ask_human" ? 2 : 3;
  const rows = byView[view].filter(
    (e) =>
      !term ||
      [e.subject, e.source, e.suggestion, e.reason].some((s) =>
        s.normalize("NFKC").toLowerCase().includes(term),
      ),
  );
  if (view === "later") rows.sort((a, b) => Date.parse(a.remindAt!) - Date.parse(b.remindAt!));
  if (view === "attention" || view === "inbox") rows.sort((a, b) => rank(a) - rank(b));
  const ids = rows
    .filter((e) => !e.read && e.kind !== "approval" && e.via !== "pending" && !snoozed(e, now))
    .map((e) => e.id);
  return { rows, byView, ids };
}

// Empty string selects the unsent new conversation. Undefined would reopen the last thread.
export function assistantTarget(event: AssistantEvent, goals: { id: string; threadId?: string }[]) {
  return event.threadId ?? goals.find((g) => g.id === event.goalId)?.threadId ?? "";
}
export function assistantFolders(projectId: string | undefined, previous: string[] | undefined) {
  return projectId && previous?.includes(projectId) ? [projectId] : [];
}
