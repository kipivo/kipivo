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
