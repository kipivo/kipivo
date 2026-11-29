import { LocaleProvider } from "@kipivo/i18n";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseUnifiedDiff } from "@kipivo/protocol";
import { splitDiffLines } from "./split-diff";
import { UnifiedDiff } from "./unified-diff";

test("aligns modifications and preserves one-sided lines, hunk headers, and context numbers", () => {
  const [file] = parseUnifiedDiff(`--- a/hello.txt
+++ b/hello.txt
@@ -5,3 +7,4 @@
-before
+after
+extra
 same
-removed
+last
@@ -19,0 +21 @@
+appended
@@ -25 +26,0 @@
-deleted
`);
  const rows = splitDiffLines(file.lines);
  expect(
    rows.map((row) => ("header" in row ? row.header.text : [row.before?.text, row.after?.text])),
  ).toEqual([
    "--- a/hello.txt",
    "+++ b/hello.txt",
    "@@ -5,3 +7,4 @@",
    ["-before", "+after"],
    [undefined, "+extra"],
    [" same", " same"],
    ["-removed", "+last"],
    "@@ -19,0 +21 @@",
    [undefined, "+appended"],
    "@@ -25 +26,0 @@",
    ["-deleted", undefined],
  ]);
  expect(rows[5]?.before?.oldLine).toBe(6);
  expect(rows[5]?.after?.newLine).toBe(9);
});

test("empty diffs render the existing empty state", () => {
  expect(splitDiffLines([])).toEqual([]);
  expect(
    renderToStaticMarkup(
      createElement(
        LocaleProvider,
        { initialLocale: "en" },
        createElement(UnifiedDiff, { content: "" }),
      ),
    ),
  ).toContain("This commit has no changes");
});
