import type { BotDeskEvent } from "@kipivo/protocol/domain";

export function sections(events: BotDeskEvent[], now = new Date()) {
  const tomorrow = new Date(now);
  tomorrow.setHours(24, 0, 0, 0);
  const chronological = (x: BotDeskEvent, y: BotDeskEvent) => Date.parse(x.at) - Date.parse(y.at);
  return {
    approvals: events
      .filter((e) => e.kind === "approval" && Date.parse(e.at) > now.getTime())
      .sort(chronological),
    todos: events
      .filter((e) =>
        e.kind === "run"
          ? e.active
          : ["jobs", "plans", "automations"].includes(e.kind) &&
            Date.parse(e.at) < tomorrow.getTime(),
      )
      .sort(chronological),
    activity: events
      .filter((e) => e.kind === "report" || e.kind === "run")
      .sort((a, b) => chronological(b, a)),
    results: events
      .filter((e) => e.kind === "run" && !e.active)
      .sort((a, b) => chronological(b, a)),
  };
}
export function exportName(input: string) {
  return (
    (input.split(/[/\\]/).pop() ?? "")
      .replace(/[^a-zA-Z0-9_\p{L} .-]+/gu, "_")
      .replace(/^[\s.]+/, "")
      .slice(0, 72) || "output.bin"
  );
}
export function encodeText(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
export function decodePreview(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

// Only the latest attempt of a task can raise a failure reminder. Keep all
// attempts in the dashboard for inspection, including runs still being checked.
export function taskBrief(events: BotDeskEvent[], now = Date.now()) {
  const recent = [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const latest = new Set<string>();
  const attention: BotDeskEvent[] = [];
  const working: BotDeskEvent[] = [];
  const finished: BotDeskEvent[] = [];
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  for (const item of recent) {
    if (item.kind === "approval" && Date.parse(item.at) > now) attention.push(item);
    if (item.kind === "jobs") {
      if (
        item.state === "blocked" ||
        item.state === "verifying" ||
        (item.reviewAt && Date.parse(item.reviewAt) <= now)
      )
        attention.push(item);
      else if (item.state === "active") working.push(item);
    }
    if (item.kind !== "run") continue;
    const key = JSON.stringify([item.workspaceId, item.botId, item.taskId ?? item.id]);
    if (item.active) working.push(item);
    else {
      if (
        !latest.has(key) &&
        (item.check === "failed" || ["failed", "denied", "interrupted"].includes(item.state ?? ""))
      )
        attention.push(item);
      if (Date.parse(item.at) >= today.getTime()) finished.push(item);
    }
    latest.add(key);
  }
  return { attention, working, finished };
}

export function projectChanges(
  bots: import("@kipivo/protocol/domain").BotDesk["bots"],
  baseline: Record<string, string>,
) {
  const projects = bots.flatMap((bot) =>
    bot.folders
      .filter((f) => f.valid && f.source)
      .map((folder) => ({
        ...folder,
        name: bot.name + " / " + folder.name,
        key: JSON.stringify([bot.workspaceId, bot.botId, folder.id]),
        workspaceId: bot.workspaceId,
        botId: bot.botId,
      })),
  );
  const next: Record<string, string> = {};
  for (const item of projects) {
    const initial = baseline[item.key] ?? item.revision;
    if (initial) next[item.key] = initial;
  }
  return {
    next,
    changes: projects.filter((item) => !item.revision || next[item.key] !== item.revision),
  };
}

export function dailyBrief(events: BotDeskEvent[], muted: string[], now = new Date()) {
  const visible = events.filter((e) => !e.projectId || !muted.includes(e.projectId));
  const { attention, working, finished } = taskBrief(visible, now.getTime());
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const reports = visible.filter((e) => e.kind === "report" && Date.parse(e.at) >= start.getTime());
  return {
    attention: attention.length,
    working: working.length,
    finished: finished.length,
    reports: reports.length,
  };
}
export function deliveryDay(now: Date, at: string, previous: string | null) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return;
  const [h, m] = at.split(":").map(Number);
  if (now.getHours() * 60 + now.getMinutes() < h! * 60 + m!) return;
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join("-");
  return day === previous ? undefined : day;
}
