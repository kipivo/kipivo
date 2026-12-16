import type { RunEvent } from "./types";

export interface ToolSource {
  id: string;
  title: string;
  url: string;
}

type ToolStatus =
  | "requested"
  | "waiting_approval"
  | "completed"
  | "cancelled"
  | "denied"
  | "failed"
  | "blocked"
  | "expired";

export interface ToolTimelineItem {
  runId: string;
  callId: string;
  toolName: string;
  needs?: number[];
  tokens?: number;
  cost?: number;
  durationMs?: number;
  capability?: string;
  displaySummary?: string;
  destination?: string;
  expiresAt?: string;
  requestedAt?: string;
  finishedAt?: string;
  status: ToolStatus;
  suggestedCapabilities?: string[];
  content?: string;
  sources?: ToolSource[];
  errorCode?: string;
}

export function parsePayload(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      // Go marshals RunEvent.Payload ([]byte) as base64 over MyGo.
      const json = raw.trimStart().startsWith("{")
        ? raw
        : new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)),
          );
      const parsed: unknown = JSON.parse(json);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

function parseNeeds(value: unknown): number[] | undefined {
  return Array.isArray(value) &&
    value.length <= 16 &&
    value.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 16)
    ? value
    : undefined;
}
function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function asStringArray(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((item): item is string => typeof item === "string" && item.length > 0);
  return out.length > 0 ? out : undefined;
}

function asSources(v: unknown): ToolSource[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ToolSource[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const url = asString(rec.url);
    if (!url) continue;
    try {
      const target = new URL(url);
      if (!["http:", "https:"].includes(target.protocol) || target.username || target.password)
        continue;
    } catch {
      continue;
    }
    out.push({
      id: asString(rec.id) ?? url,
      title: asString(rec.title) ?? url,
      url,
    });
  }
  return out.length > 0 ? out : undefined;
}

function asToolStatus(v: unknown): ToolStatus {
  switch (v) {
    case "completed":
    case "cancelled":
    case "denied":
    case "failed":
    case "expired":
    case "blocked":
    case "waiting_approval":
      return v;
    default:
      return "completed";
  }
}

/**
 * Applies committed run events onto the chronological tool timeline while
 * preserving each call's original request position across out-of-order finishes.
 */
export function applyRunEventsToTimeline(
  prev: ToolTimelineItem[],
  events: RunEvent[],
): ToolTimelineItem[] {
  let next = prev;
  const ensureMutable = () => {
    if (next === prev) next = [...prev];
  };

  for (const ev of events) {
    if (
      ev.kind !== "tool.requested" &&
      ev.kind !== "approval.required" &&
      ev.kind !== "tool.finished"
    ) {
      continue;
    }
    const data = parsePayload(ev.payload);
    const callId = asString(data?.callId);
    if (!callId) continue;

    ensureMutable();
    const idx = next.findIndex((item) => item.runId === ev.runId && item.callId === callId);
    const existing = idx >= 0 ? next[idx]! : null;

    if (ev.kind === "tool.requested") {
      const updated: ToolTimelineItem = {
        runId: ev.runId,
        callId,
        toolName: asString(data?.toolName) ?? existing?.toolName ?? "tool",
        capability: asString(data?.capability) ?? existing?.capability,
        displaySummary: asString(data?.displaySummary) ?? existing?.displaySummary,
        destination: asString(data?.destination) ?? existing?.destination,
        status: existing?.status ?? "requested",
        needs: parseNeeds(data?.needs),
        requestedAt: ev.createdAt,
        suggestedCapabilities: existing?.suggestedCapabilities,
        content: existing?.content,
        sources: existing?.sources,
        errorCode: existing?.errorCode,
      };
      if (idx >= 0) next[idx] = updated;
      else next.push(updated);
    } else if (ev.kind === "approval.required") {
      if (existing && existing.status !== "requested" && existing.status !== "waiting_approval")
        continue;
      const updated: ToolTimelineItem = {
        runId: ev.runId,
        callId,
        toolName: asString(data?.toolName) ?? existing?.toolName ?? "tool",
        capability: asString(data?.capability) ?? existing?.capability,
        displaySummary: asString(data?.displaySummary) ?? existing?.displaySummary,
        destination: asString(data?.destination) ?? existing?.destination,
        status: "waiting_approval",
        expiresAt: asString(data?.expiresAt),
        requestedAt: existing?.requestedAt ?? ev.createdAt,
        suggestedCapabilities:
          asStringArray(data?.suggestedCapabilities) ?? existing?.suggestedCapabilities,
        content: existing?.content,
        sources: existing?.sources,
        errorCode: existing?.errorCode,
      };
      if (idx >= 0) next[idx] = updated;
      else next.push(updated);
    } else if (ev.kind === "tool.finished") {
      const updated: ToolTimelineItem = {
        runId: ev.runId,
        callId,
        toolName: asString(data?.toolName) ?? existing?.toolName ?? "tool",
        capability: asString(data?.capability) ?? existing?.capability,
        displaySummary: asString(data?.displaySummary) ?? existing?.displaySummary,
        destination: asString(data?.destination) ?? existing?.destination,
        status: asToolStatus(data?.status),
        needs: parseNeeds(data?.needs) ?? existing?.needs,
        durationMs: typeof data?.durationMs === "number" ? data.durationMs : undefined,
        tokens: typeof data?.tokens === "number" ? data.tokens : undefined,
        cost: typeof data?.cost === "number" ? data.cost : undefined,
        requestedAt: existing?.requestedAt,
        finishedAt: ev.createdAt,
        suggestedCapabilities: undefined,
        content: asString(data?.content) ?? existing?.content,
        sources: asSources(data?.sources) ?? existing?.sources,
        errorCode: asString(data?.errorCode),
      };
      if (idx >= 0) next[idx] = updated;
      else next.push(updated);
    }
  }

  return next;
}
