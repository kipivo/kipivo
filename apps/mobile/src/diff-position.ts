import type { UnifiedDiffFile } from "@kipivo/protocol";

export function sourceRow(file: UnifiedDiffFile, side: "oldLine" | "newLine", input: string) {
  if (!/^\d+$/.test(input) || Number(input) < 1) return -1;
  return file.lines.findIndex((line) => line[side] === Number(input));
}

export function adjacentHunk(file: UnifiedDiffFile, row: number, direction: "next" | "previous") {
  const hunk =
    direction === "next"
      ? file.hunks.find((item) => item.start > row)
      : file.hunks.findLast((item) => item.start < row);
  return hunk?.start;
}
