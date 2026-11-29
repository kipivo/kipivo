import type { UnifiedDiffLine } from "@kipivo/protocol";

type SplitRow = { header: UnifiedDiffLine } | { before?: UnifiedDiffLine; after?: UnifiedDiffLine };

export function splitDiffLines(lines: readonly UnifiedDiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let deletions: UnifiedDiffLine[] = [];
  let additions: UnifiedDiffLine[] = [];
  function flush() {
    for (let i = 0; i < Math.max(deletions.length, additions.length); i++) {
      rows.push({ before: deletions[i], after: additions[i] });
    }
    deletions = [];
    additions = [];
  }
  for (const line of lines) {
    if (line.kind === "deletion") deletions.push(line);
    else if (line.kind === "addition") additions.push(line);
    else {
      flush();
      rows.push(line.kind === "context" ? { before: line, after: line } : { header: line });
    }
  }
  flush();
  return rows;
}
