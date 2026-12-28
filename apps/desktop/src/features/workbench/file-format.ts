import { mergeReferences } from "../../app/chat-drafts.js";
import type { FileReference } from "../../bindings.gen.js";

export type CsvCell = { value: string; from: number; to: number; quoted: boolean };
export type CsvRow = { cells: CsvCell[]; start: number; end: number; index: number };

// Count the same set of references the composer will attach. Filtered-out
// records still count, while a repeated citation only uses one slot.
export function csvSelection(
  file: Pick<FileReference, "path" | "version">,
  rows: CsvRow[],
  indices: number[],
  attached: FileReference[],
) {
  const selected: FileReference[] = [];
  for (const i of indices.toSorted((a, b) => a - b)) {
    const row = rows[i];
    if (row && i > 0)
      selected.push({
        path: file.path,
        version: file.version,
        start: row.start,
        end: row.end,
        header: rows[0]!.end,
      });
  }
  return { selected, count: mergeReferences(attached, selected).length };
}

// Unicode folding may change the length of a lowercased copy. Always use
// indices from the original line, with literal search syntax like the host.
export function searchLiteral(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

export function documentKind(path: string) {
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  if (/\.csv$/i.test(path)) return "csv";
  if (/\.txt$/i.test(path)) return "text";
  return "source";
}

export function textLines(source: string) {
  return source
    .replace(/\n$/, "")
    .split("\n")
    .map((s) => s.replace(/\r$/, ""));
}

export function preserveSource(original: string, input: string) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const ending = original.match(/\r?\n/)?.[0] ?? "\n";
  const lines = original.split("\n");
  return (
    bom +
    body
      .split("\n")
      .map((line, i, a) => {
        if (i === a.length - 1) return line;
        return line + (i >= lines.length - 1 ? ending : lines[i]!.endsWith("\r") ? "\r\n" : "\n");
      })
      .join("")
  );
}

// Keep exact offsets in the original input, including quoted newlines, BOM
// and the original spelling of fields that the user did not edit.
export function csvRecords(text: string): CsvRow[] | undefined {
  const rows: CsvRow[] = [];
  let pos = text.startsWith("\uFEFF") ? 1 : 0,
    line = 1,
    count = 0;
  while (pos < text.length) {
    const start = line,
      cells: CsvCell[] = [];
    while (true) {
      if (++count > 16000 || cells.length >= 160) return;
      const from = pos,
        quoted = text[pos] === '"';
      let value = "";
      if (quoted) {
        pos++;
        let closed = false;
        while (pos < text.length) {
          const c = text[pos++]!;
          if (c === '"') {
            if (text[pos] !== '"') {
              closed = true;
              break;
            }
            pos++;
          }
          if (c === "\n") line++;
          value += c;
        }
        if (!closed) return;
      } else {
        while (pos < text.length && text[pos] !== "," && text[pos] !== "\r" && text[pos] !== "\n") {
          if (text[pos] === '"') return;
          pos++;
        }
        value = text.slice(from, pos);
      }
      cells.push({ value, from, to: pos, quoted });
      if (text[pos] !== ",") break;
      pos++;
    }
    rows.push({ cells, start, end: line, index: rows.length });
    if (pos === text.length) break;
    if (text[pos] === "\r") pos++;
    if (text[pos] !== "\n") return;
    pos++;
    line++;
  }
  return rows.length ? rows : undefined;
}

export function replaceCell(text: string, cell: CsvCell, value: string) {
  const newline = cell.value.match(/\r?\n/)?.[0] ?? text.match(/\r?\n/)?.[0] ?? "\n";
  const next = value.replace(/\r\n?/g, "\n").replaceAll("\n", newline);
  if (next === cell.value) return text;
  const encoded =
    cell.quoted || /[,"\r\n]/.test(next) ? '"' + next.replaceAll('"', '""') + '"' : next;
  return text.slice(0, cell.from) + encoded + text.slice(cell.to);
}

// GFM list positions point at the list marker, after any block quotes.
// Keep all original characters, including quote prefixes, BOM and CRLF.
export function taskMarker(line: string, column?: number) {
  const offset =
    column === undefined
      ? (line.match(/^\s*(?:>\s*)*/)?.[0].length ?? 0)
      : column - 1 + (line.startsWith("\uFEFF") ? 1 : 0);
  const marker = /^(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\](?=[\s]|$)/.exec(line.slice(offset));
  if (!marker) return;
  return { index: offset + marker[0].length - 2, checked: marker[1] !== " " };
}

export function toggleCheckbox(text: string, line: number, column?: number) {
  const lines = text.split("\n");
  if (line < 1 || line > lines.length) return text;
  const source = lines[line - 1]!;
  const mark = taskMarker(source, column);
  if (!mark) return text;
  lines[line - 1] =
    source.slice(0, mark.index) + (mark.checked ? " " : "x") + source.slice(mark.index + 1);
  return lines.join("\n");
}

export function diffCoordinates(diff: string) {
  let before = 0,
    after = 0;
  let inHunk = false;
  return diff.split("\n").map((text) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      inHunk = true;
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      return { text, style: "region" };
    }
    // A line beginning with --- or +++ inside a hunk is an ordinary edit.
    if (!inHunk) return { text, style: "file-label" };
    if (text.startsWith("-")) return { text, style: "removed", side: "before", line: before++ };
    if (text.startsWith("+")) return { text, style: "added", side: "after", line: after++ };
    if (text.startsWith(" ")) {
      return { text, style: "", side: "after", beforeLine: before++, line: after++ };
    }
    return { text, style: "" };
  });
}

export function diffReference(
  row: ReturnType<typeof diffCoordinates>[number],
  path: string,
  version: string,
  taskId?: string,
): FileReference | undefined {
  if (!row.side || !row.line) return;
  return { path, version, taskId, side: row.side, start: row.line, end: row.line };
}
