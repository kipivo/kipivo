import type { HistoryMessagePart, HistoryRunRecord } from "./types.js";

/** Maximum character budget of restored history injected into a new native Harness session. */
export const RESTORED_HISTORY_MAX_CHARS = 64_000;
/** Most recent agent runs restored with full tool call/result details. */
export const RESTORED_RUNS_IN_FULL = 5;
const EARLIER_MESSAGE_MAX_CHARS = 300;

function formatPart(part: HistoryMessagePart, omitSuccessfulSkillBody: boolean): string {
  if (part.type === "text") {
    return part.text;
  }
  if (part.type === "tool_call") {
    return `[Call ${part.name}${part.argumentsSummary ? ` ${part.argumentsSummary}` : ""}]`;
  }
  // When restoring to a fresh session, omit historical successful skill bodies so the agent reads the latest SKILL.md.
  if (omitSuccessfulSkillBody && part.name === "skill" && !part.isError) {
    return "[Skill read. Historical text omitted; re-read current SKILL.md from the skill catalog before using.]";
  }
  return `[${part.name} ${part.isError ? "failed" : "returned"}${part.content ? `: ${part.content}` : ""}]`;
}

function renderFullRun(run: HistoryRunRecord): string {
  const header = `### Run ${run.runId} (${run.createdAt}, ${run.triggerKind}: ${run.triggerSummary}, status=${run.status})`;
  const body = run.messages
    .map((msg) => {
      const text = msg.parts.map((p) => formatPart(p, true)).join("\n");
      return `[${msg.role}] ${text}`;
    })
    .join("\n");
  return `${header}\n${body}`;
}

function renderCompactHumanOnlyRun(run: HistoryRunRecord): string | null {
  const humanLines = run.messages
    .filter((m) => m.role === "user")
    .map((m) =>
      m.parts
        .filter((p): p is Extract<HistoryMessagePart, { type: "text" }> => p.type === "text")
        .map((p) => p.text)
        .join(" ")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .map((line) =>
      line.length > EARLIER_MESSAGE_MAX_CHARS
        ? `${line.slice(0, EARLIER_MESSAGE_MAX_CHARS - 3)}...`
        : line,
    );
  if (humanLines.length === 0) return null;
  return `- (${run.createdAt}, ${run.runId}) [user] ${humanLines.join(" | ")}`;
}

/**
 * Compiles recovered conversation history within a strict character budget:
 * - Restores the last `fullRuns` (default 5) runs in full (excluding `unknown` unconfirmed runs).
 * - Fills remaining budget up to `maxChars` (default 64,000) with earlier user turns.
 * - Omits historical successful `skill` tool output bodies while preserving errors & business results.
 */
export function buildRestoredHistory(
  runs: readonly HistoryRunRecord[],
  options: { maxChars?: number; fullRuns?: number; transcriptPath?: string } = {},
): { text: string; includedRunCount: number; omittedRunCount: number } {
  const maxChars = options.maxChars ?? RESTORED_HISTORY_MAX_CHARS;
  const fullRuns = options.fullRuns ?? RESTORED_RUNS_IN_FULL;

  // Never auto-inject unconfirmed `unknown` runs into model context before reconciliation.
  const eligible = runs.filter((r) => r.status !== "unknown");
  if (eligible.length === 0) {
    return { text: "", includedRunCount: 0, omittedRunCount: 0 };
  }

  const splitIndex = Math.max(0, eligible.length - fullRuns);
  const recentSlice = eligible.slice(splitIndex);
  const olderSlice = eligible.slice(0, splitIndex);

  const recentBlocks: string[] = [];
  let usedChars = 0;
  let includedCount = 0;

  // Include recent runs from newest backwards so the latest context always fits.
  for (let i = recentSlice.length - 1; i >= 0; i -= 1) {
    const rendered = renderFullRun(recentSlice[i]!);
    if (usedChars + rendered.length > maxChars && recentBlocks.length > 0) {
      break;
    }
    const bounded =
      rendered.length > maxChars ? `${rendered.slice(0, maxChars - 24)}\n...[truncated]` : rendered;
    recentBlocks.unshift(bounded);
    usedChars += bounded.length + 2;
    includedCount += 1;
  }

  // Fill any remaining budget with earlier human turns (newest backwards).
  const earlierLines: string[] = [];
  for (let i = olderSlice.length - 1; i >= 0; i -= 1) {
    const line = renderCompactHumanOnlyRun(olderSlice[i]!);
    if (!line) continue;
    if (usedChars + line.length + 2 > maxChars) break;
    earlierLines.unshift(line);
    usedChars += line.length + 2;
    includedCount += 1;
  }

  const sections: string[] = ["[Recovered Conversation History]"];
  if (options.transcriptPath) {
    sections.push(`Full archive JSONL: ${options.transcriptPath}`);
  }
  if (earlierLines.length > 0) {
    sections.push("Earlier user turns:\n" + earlierLines.join("\n"));
  }
  if (recentBlocks.length > 0) {
    sections.push(recentBlocks.join("\n\n"));
  }

  return {
    text: sections.join("\n\n"),
    includedRunCount: includedCount,
    omittedRunCount: Math.max(0, eligible.length - includedCount),
  };
}
