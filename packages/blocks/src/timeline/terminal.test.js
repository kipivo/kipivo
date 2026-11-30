import { LocaleProvider } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TerminalText } from "./raw-terminal";
import { RunTimings } from "./run-timings";
import {
  highlightTerminal,
  matchingTerminalPages,
  terminalPages,
  terminalPageSearchContext,
  terminalSpans,
} from "./terminal-text";

test("discards unsafe terminal sequences while preserving text and basic colors", () => {
  const text =
    "\x1b[31mred\x1b[0m " +
    "\x1b]8;;javascript:evil\x1b\\link\x1b]8;;\x07 " +
    "\x1b[2J\x1bPignored\x1b\\\x9dmore ignored\x9c" +
    "\x1b(0safe\x00 \u202ehere\t\n";
  const output = terminalSpans(text);
  expect(output).toEqual([
    { text: "red", color: 1, bold: false },
    { text: " link safe here\t\n", bold: false },
  ]);
});

test("search highlights literal text across styles and React escapes terminal HTML", () => {
  const text = "A\x1b[1;32m+B\x1b[0m <img src=bad onerror=evil> \x1b]52;clipboard\x07";
  const result = highlightTerminal(terminalSpans(text), "a+b");
  expect(
    result
      .filter(({ match }) => match)
      .map((span) => span.text)
      .join(""),
  ).toBe("A+B");
  const html = renderToStaticMarkup(
    createElement(TerminalText, { spans: terminalSpans(text), search: "a+b" }),
  );
  expect(html.match(/<mark/g)).toHaveLength(2);
  expect(html).toContain("&lt;img");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("clipboard");
});

test("renders all reported phases, ordered checks, and failed check status", () => {
  const html = renderToStaticMarkup(
    createElement(
      LocaleProvider,
      { initialLocale: "en" },
      createElement(RunTimings, {
        timings: {
          queuedMs: 23,
          worktreeMs: 0,
          executorMs: 1250,
          checks: [{ name: " lint command ", durationMs: 444, ok: false }],
          mergeMs: 94,
        },
      }),
    ),
  );
  expect(html).toContain("Stage timings");
  expect(html).toContain("23 ms");
  expect(html).toContain("0 ms");
  expect(html).toContain("1.25 s");
  expect(html).toContain("444 ms");
  expect(html).toContain("94 ms");
  expect(html).toContain("Failed");
  expect(html.indexOf("lint command")).toBeLessThan(html.indexOf(">Merge<"));
  expect(html.match(/<meter/g)).toHaveLength(5);
});

test("search covers the entire inline log, including styled matches spanning pages", () => {
  const text = "x".repeat(49_997) + "\x1b[31mAll Pages\x1b[0m";
  const document = terminalPages(text, 10_000);
  expect(document.pages.length).toBe(6);
  expect(matchingTerminalPages(document, "all pages")).toEqual([4, 5]);
  expect(matchingTerminalPages(document, "does not appear")).toEqual([]);
  const marked = [4, 5].flatMap((index) => {
    const page = document.pages[index];
    const context = terminalPageSearchContext(document.text, page, "all pages");
    return highlightTerminal(page.spans, "all pages", context).filter(({ match }) => match);
  });
  expect(marked.map((span) => span.text).join("")).toBe("All Pages");
  expect(marked.every(({ color }) => color === 1)).toBe(true);
});
