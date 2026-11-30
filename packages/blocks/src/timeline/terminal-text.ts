export type TerminalSpan = { text: string; color?: number; bold: boolean };

type Format = Omit<TerminalSpan, "text">;
const escape = 0x1b;
const csi = 0x9b;
const stringTerminators = new Set([0x07, 0x18, 0x1a, 0x9c]);
const controlStrings = new Set([0x90, 0x98, 0x9d, 0x9e, 0x9f]);
const afterEscape = new Set(["]", "P", "X", "^", "_"]);

export function terminalSpans(content: string): TerminalSpan[] {
  const spans: TerminalSpan[] = [];
  let format: Format = { bold: false };
  let text = "";

  function flush() {
    if (!text) return;
    const last = spans.at(-1);
    if (last && last.color === format.color && last.bold === format.bold) last.text += text;
    else spans.push({ ...format, text });
    text = "";
  }

  for (let i = 0; i < content.length; i++) {
    const code = content.charCodeAt(i);
    if (code === csi || (code === escape && content[i + 1] === "[")) {
      const start = i + (code === csi ? 1 : 2);
      i = start;
      while (i < content.length && isCsiParameter(content.charCodeAt(i))) i++;
      if (content[i] === "m" && i - start <= 64) {
        flush();
        format = sgr(format, content.slice(start, i));
      }
      if (!isCsiFinal(content.charCodeAt(i))) i--;
      continue;
    }
    if (controlStrings.has(code) || (code === escape && afterEscape.has(content[i + 1] ?? ""))) {
      i += code === escape ? 2 : 1;
      while (i < content.length && !stringTerminators.has(content.charCodeAt(i))) {
        if (content.charCodeAt(i) === escape && content[i + 1] === "\\") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (code === escape) {
      const next = i + 1;
      i = next;
      while (content.charCodeAt(i) >= 0x20 && content.charCodeAt(i) <= 0x2f) i++;
      if (!(content.charCodeAt(i) >= 0x30 && content.charCodeAt(i) <= 0x7e)) i--;
      continue;
    }
    if (safeCharacter(code)) text += content[i];
  }
  flush();
  return spans;
}

const isCsiParameter = (code: number) => code >= 0x20 && code <= 0x3f;
const isCsiFinal = (code: number) => code >= 0x40 && code <= 0x7e;

function safeCharacter(code: number) {
  return (
    code === 9 ||
    code === 10 ||
    (code >= 0x20 &&
      (code < 0x7f || code > 0x9f) &&
      code !== 0x061c &&
      code !== 0x200e &&
      code !== 0x200f &&
      (code < 0x202a || code > 0x202e) &&
      (code < 0x2066 || code > 0x2069))
  );
}

function sgr(initial: Format, parameters: string): Format {
  if (!/^[0-9;]*$/.test(parameters)) return initial;
  const codes = parameters.split(";").map(Number);
  let format = { ...initial };
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    if (code === 0) format = { bold: false };
    else if (code === 1 || code === 22) format.bold = code === 1;
    else if (code === 39) delete format.color;
    else if (code >= 30 && code <= 37) format.color = code - 30;
    else if (code >= 90 && code <= 97) format.color = code - 82;
    else if (code === 38 || code === 48 || code === 58) {
      const mode = codes[i + 1];
      if (mode === 5) i += 2;
      else if (mode === 2) i += 4;
    }
  }
  return format;
}

function searchPattern(search: string) {
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "giu");
}

export function highlightTerminal(
  spans: readonly TerminalSpan[],
  search: string,
  context?: { before: string; after: string },
): (TerminalSpan & { match?: boolean })[] {
  const query = search.trim();
  if (!query) return [...spans];
  const before = context?.before ?? "";
  const after = context?.after ?? "";
  const text = before + spans.map((span) => span.text).join("") + after;
  const matches = text.matchAll(searchPattern(query));
  let match = matches.next().value;
  let start = before.length;
  const result: (TerminalSpan & { match?: boolean })[] = [];

  for (const span of spans) {
    const end = start + span.text.length;
    let cursor = start;
    while (match && match.index < end) {
      const matchStart = match.index;
      const matchEnd = matchStart + match[0].length;
      if (matchEnd <= cursor) {
        match = matches.next().value;
        continue;
      }
      if (cursor < matchStart)
        result.push({ ...span, text: span.text.slice(cursor - start, matchStart - start) });
      const highlightStart = Math.max(cursor, matchStart);
      const highlightEnd = Math.min(end, matchEnd);
      result.push({
        ...span,
        text: span.text.slice(highlightStart - start, highlightEnd - start),
        match: true,
      });
      cursor = highlightEnd;
      if (cursor === matchEnd) match = matches.next().value;
      if (cursor === end) break;
    }
    if (cursor < end) result.push({ ...span, text: span.text.slice(cursor - start) });
    start = end;
  }
  return result;
}

type TerminalPage = { start: number; end: number; spans: readonly TerminalSpan[] };

export function terminalPages(content: string, pageLimit = 16_000) {
  const spans = terminalSpans(content);
  const text = spans.map((span) => span.text).join("");
  const pages: TerminalPage[] = [];
  const limit = Math.max(2, pageLimit);
  let index = 0;
  let spanStart = 0;
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + limit, text.length);
    const newline = text.slice(start, end).lastIndexOf("\n");
    if (newline >= Math.floor(limit * 0.75)) end = start + newline + 1;
    const next = text.charCodeAt(end);
    if (next >= 0xdc00 && next <= 0xdfff && end > start + 1) end--;
    const visible: TerminalSpan[] = [];
    while (index < spans.length) {
      const span = spans[index]!;
      const spanEnd = spanStart + span.text.length;
      const from = Math.max(start, spanStart);
      const to = Math.min(end, spanEnd);
      if (from < to)
        visible.push(
          from === spanStart && to === spanEnd
            ? span
            : { ...span, text: span.text.slice(from - spanStart, to - spanStart) },
        );
      if (spanEnd <= end) {
        spanStart = spanEnd;
        index++;
      }
      if (to === end) break;
    }
    pages.push({ start, end, spans: visible });
    start = end;
  }
  return { text, pages };
}

export function matchingTerminalPages(document: ReturnType<typeof terminalPages>, search: string) {
  const query = search.trim();
  if (!query) return document.pages.map((_, index) => index);
  const pattern = searchPattern(query);
  return document.pages.flatMap((page, index) => {
    const offset = Math.max(0, page.start - (query.length - 1));
    const text = document.text.slice(offset, page.end + query.length - 1);
    for (const match of text.matchAll(pattern)) {
      const start = match.index + offset;
      if (start >= page.end) break;
      if (start + match[0].length > page.start) return [index];
    }
    return [];
  });
}

export function terminalPageSearchContext(text: string, page: TerminalPage, search: string) {
  const padding = Math.max(0, search.trim().length - 1);
  return {
    before: text.slice(Math.max(0, page.start - padding), page.start),
    after: text.slice(page.end, page.end + padding),
  };
}
