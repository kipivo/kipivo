import { expect, test } from "bun:test";
import { createDiffHighlighter } from "./diff-highlight";

test("syntax highlights visible source without transforming its text", () => {
  const text = 'const value = "//<b>" + 42; // trailing comment';
  const highlightTs = createDiffHighlighter("src/config.ts");
  expect(highlightTs).toBeDefined();
  const tokens = highlightTs!(text);
  expect(tokens.filter(({ kind }) => kind).map(({ kind }) => kind)).toEqual([
    "keyword",
    "string",
    "number",
    "comment",
  ]);
  expect(tokens.map(({ text }) => text).join("")).toBe(text);
  expect(createDiffHighlighter("src/unknown.ext")).toBeUndefined();
  const longLine = "const ".repeat(100);
  const highlightLarge = createDiffHighlighter("src/large.ts");
  expect(highlightLarge).toBeDefined();
  expect(highlightLarge!(longLine)).toEqual([{ text: longLine }]);
});
