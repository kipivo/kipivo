export interface DiffLine {
  kind: "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface ParsedDiffFile {
  oldPath: string;
  newPath: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface InlineReviewComment {
  id: string;
  file: string;
  lineRange: [number, number];
  body: string;
}

export function parseUnifiedDiff(unifiedText: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  const lines = unifiedText.split(/\r?\n/);

  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      if (currentFile) files.push(currentFile);
      currentFile = {
        oldPath: "",
        newPath: "",
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      currentHunk = null;
      continue;
    }

    if (!currentFile) {
      if (line.startsWith("--- ")) {
        currentFile = {
          oldPath: stripDiffPrefix(line.slice(4)),
          newPath: "",
          additions: 0,
          deletions: 0,
          hunks: [],
        };
      }
      continue;
    }

    if (line.startsWith("--- ")) {
      currentFile.oldPath = stripDiffPrefix(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      currentFile.newPath = stripDiffPrefix(line.slice(4));
      continue;
    }

    if (line.startsWith("@@ ")) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      oldLine = match ? Number(match[1]) : 1;
      newLine = match ? Number(match[2]) : 1;
      currentHunk = {
        header: line,
        oldStart: oldLine,
        newStart: newLine,
        lines: [],
      };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith("+") && !line.startsWith("+++")) {
      currentHunk.lines.push({ kind: "add", oldLine: null, newLine, text: line.slice(1) });
      newLine += 1;
      currentFile.additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      currentHunk.lines.push({ kind: "del", oldLine, newLine: null, text: line.slice(1) });
      oldLine += 1;
      currentFile.deletions += 1;
    } else if (line.startsWith(" ")) {
      currentHunk.lines.push({ kind: "context", oldLine, newLine, text: line.slice(1) });
      oldLine += 1;
      newLine += 1;
    }
  }

  if (currentFile) files.push(currentFile);
  return files;
}

export function formatReviewCommentsForSteer(comments: readonly InlineReviewComment[]): string {
  if (comments.length === 0) return "";
  return [
    "Please address these inline code review comments:",
    ...comments.map(
      (c, idx) => `${idx + 1}. ${c.file} (L${c.lineRange[0]}-L${c.lineRange[1]}): ${c.body}`,
    ),
  ].join("\n");
}

function stripDiffPrefix(raw: string): string {
  return raw.replace(/^[ab]\//, "").trim();
}
