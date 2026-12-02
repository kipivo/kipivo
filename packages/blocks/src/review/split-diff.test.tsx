import { LocaleProvider } from "@kipivo/i18n";
import { parseUnifiedDiff } from "@kipivo/protocol";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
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
  expect(file).toBeDefined();
  if (!file) return;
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
  const contextRow = rows[5];
  expect(contextRow && "before" in contextRow ? contextRow.before?.oldLine : undefined).toBe(6);
  expect(contextRow && "after" in contextRow ? contextRow.after?.newLine : undefined).toBe(9);
});

test("empty diffs render the existing empty state", () => {
  expect(splitDiffLines([])).toEqual([]);
  expect(
    renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <UnifiedDiff content="" />
      </LocaleProvider>,
    ),
  ).toContain("This commit has no changes");
});
