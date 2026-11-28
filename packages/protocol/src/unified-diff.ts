export type UnifiedDiffLine = {
  text: string;
  kind: "meta" | "hunk" | "addition" | "deletion" | "context";
  oldLine?: number;
  newLine?: number;
};

export type UnifiedDiffHunk = {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** Inclusive header index and exclusive end index in the file's lines. */
  start: number;
  end: number;
};

export type UnifiedDiffFile = {
  oldPath: string | null;
  newPath: string | null;
  additions: number;
  deletions: number;
  hunks: UnifiedDiffHunk[];
  lines: UnifiedDiffLine[];
};

const nullPath = "/dev/null";
const gitQuoted = /^"(?:[^"\\]|\\.)*"/;
const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const escapes: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

function unquote(path: string) {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  return path.slice(1, -1).replace(/(?:\\[0-3][0-7]{2})+|\\./g, (escape) => {
    if (escape.length === 2) return escapes[escape[1]!] ?? escape;
    const bytes = escape
      .split("\\")
      .slice(1)
      .map((octal) => Number.parseInt(octal, 8));
    try {
      return decodeURIComponent(
        bytes.map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""),
      );
    } catch {
      return String.fromCharCode(...bytes);
    }
  });
}

function patchPath(path: string, prefix: "a/" | "b/") {
  const value = unquote(gitQuoted.exec(path)?.[0] ?? path.split("\t", 1)[0]!);
  if (value === nullPath) return null;
  return value.startsWith(prefix) ? value.slice(2) : value;
}

function gitPaths(header: string): [string | null, string | null] {
  const quotedOld = gitQuoted.exec(header)?.[0];
  if (quotedOld)
    return [patchPath(quotedOld, "a/"), patchPath(header.slice(quotedOld.length + 1), "b/")];
  const quotedNew = header.indexOf(' "b/');
  if (quotedNew !== -1 && gitQuoted.test(header.slice(quotedNew + 1))) {
    return [
      patchPath(header.slice(0, quotedNew), "a/"),
      patchPath(header.slice(quotedNew + 1), "b/"),
    ];
  }
  // Git leaves spaces unquoted. Equal paths (including mode-only and binary diffs)
  // have a unique midpoint; extended headers disambiguate renames and copies.
  const midpoint = (header.length - 1) / 2;
  const split =
    Number.isInteger(midpoint) &&
    header.startsWith(" b/", midpoint) &&
    header.slice(2, midpoint) === header.slice(midpoint + 3)
      ? midpoint
      : header.indexOf(" b/");
  return split === -1
    ? [null, null]
    : [patchPath(header.slice(0, split), "a/"), patchPath(header.slice(split + 1), "b/")];
}

/** Parse Git and unified patches, including a partial last file or hunk. */
export function parseUnifiedDiff(content: string): UnifiedDiffFile[] {
  if (!content) return [];
  const files: UnifiedDiffFile[] = [];
  const source = content.split("\n");
  if (source.at(-1) === "") source.pop();
  let file: UnifiedDiffFile | undefined;
  let hunk: UnifiedDiffHunk | undefined;
  let oldRemaining = 0;
  let newRemaining = 0;
  let git = false;
  let hasFileHeaders = false;

  function startFile(oldPath: string | null = null, newPath: string | null = null) {
    hunk = undefined;
    hasFileHeaders = false;
    const entry = { oldPath, newPath, lines: [], hunks: [], additions: 0, deletions: 0 };
    files.push(entry);
    return entry;
  }

  for (let i = 0; i < source.length; i += 1) {
    const text = source[i]!;
    // Keep CRs in diff content (e.g. files using CRLF), but exclude them from metadata.
    const header = text.endsWith("\r") ? text.slice(0, -1) : text;
    if (header.startsWith("diff --git ")) {
      file = startFile(...gitPaths(header.slice(11)));
      git = true;
      file.lines.push({ text: header, kind: "meta" });
      continue;
    }
    const ranges = hunkHeader.exec(header);
    if (ranges) {
      file ??= startFile();
      hunk = {
        oldStart: Number(ranges[1]),
        oldCount: Number(ranges[2] ?? 1),
        newStart: Number(ranges[3]),
        newCount: Number(ranges[4] ?? 1),
        start: file.lines.length,
        end: file.lines.length + 1,
      };
      oldRemaining = hunk.oldCount;
      newRemaining = hunk.newCount;
      file.hunks.push(hunk);
      file.lines.push({ text: header, kind: "hunk" });
      continue;
    }
    if (file && hunk) {
      const oldLine = hunk.oldStart + hunk.oldCount - oldRemaining;
      const newLine = hunk.newStart + hunk.newCount - newRemaining;
      let line: UnifiedDiffLine | undefined;
      if (text.startsWith("+") && newRemaining > 0) {
        file.additions += 1;
        newRemaining -= 1;
        line = { text, kind: "addition", newLine };
      } else if (text.startsWith("-") && oldRemaining > 0) {
        file.deletions += 1;
        oldRemaining -= 1;
        line = { text, kind: "deletion", oldLine };
      } else if (text.startsWith(" ") && oldRemaining > 0 && newRemaining > 0) {
        oldRemaining -= 1;
        newRemaining -= 1;
        line = { text, kind: "context", oldLine, newLine };
      } else if (text.startsWith("\\ ")) {
        line = { text: header, kind: "meta" };
      }
      if (line) {
        file.lines.push(line);
        hunk.end = file.lines.length;
        continue;
      }
      hunk = undefined;
    }
    const next = source[i + 1];
    if (header.startsWith("--- ") && next?.startsWith("+++ ")) {
      if (!file || hasFileHeaders) {
        file = startFile();
        git = false;
      }
      file.oldPath = patchPath(header.slice(4), "a/");
      file.newPath = patchPath(next.slice(4).replace(/\r$/, ""), "b/");
      hasFileHeaders = true;
      file.lines.push(
        { text: header, kind: "meta" },
        { text: next.replace(/\r$/, ""), kind: "meta" },
      );
      i += 1;
      continue;
    }
    file ??= startFile();
    if (git) {
      if (header.startsWith("new file mode ")) file.oldPath = null;
      if (header.startsWith("deleted file mode ")) file.newPath = null;
      if (header.startsWith("rename from ") || header.startsWith("copy from ")) {
        file.oldPath = unquote(header.slice(header.indexOf(" from ") + 6));
      }
      if (header.startsWith("rename to ") || header.startsWith("copy to ")) {
        file.newPath = unquote(header.slice(header.indexOf(" to ") + 4));
      }
    }
    file.lines.push({ text: header, kind: "meta" });
  }
  return files;
}
