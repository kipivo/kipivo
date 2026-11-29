import { expect, test } from "bun:test";
import { createDiffHighlighter } from "./diff-highlight";

test("syntax highlights visible source without transforming its text", () => {
  const text = 'const value = "//<b>" + 42; // trailing comment';
  const tokens = createDiffHighlighter("src/config.ts")(text);
  expect(tokens.filter(({ kind }) => kind).map(({ kind }) => kind)).toEqual([
    "keyword",
    "string",
    "number",
    "comment",
  ]);
  expect(tokens.map(({ text }) => text).join("")).toBe(text);
  expect(createDiffHighlighter("src/unknown.ext")).toBeUndefined();
  const longLine = "const ".repeat(100);
  expect(createDiffHighlighter("src/large.ts")(longLine)).toEqual([{ text: longLine }]);
});
