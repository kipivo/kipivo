import { expect, test } from "bun:test";
import { parseUnifiedDiff } from "@kipivo/protocol";
import { adjacentHunk, sourceRow } from "../src/diff-position";

test("navigates a large renamed file across omitted lines and a partial final hunk", () => {
  const lines = Array.from({ length: 5100 }, (_, i) => " line " + i);
  const [file] = parseUnifiedDiff(
    [
      "diff --git a/old b/new",
      "rename from old",
      "rename to new",
      "@@ -1,5100 +1,5100 @@",
      ...lines,
      "@@ -6000,2 +6100,2 @@",
      "-deleted",
      "+added",
    ].join("\n"),
  );
  expect(file?.newPath).toBe("new");
  const [first, last] = file!.hunks;
  expect(adjacentHunk(file!, first!.start, "next")).toBe(last!.start);
  expect(adjacentHunk(file!, last!.start, "previous")).toBe(first!.start);
  expect(sourceRow(file!, "oldLine", "6000")).toBe(last!.start + 1);
  expect(sourceRow(file!, "newLine", "6100")).toBe(last!.start + 2);
  expect(sourceRow(file!, "newLine", "6000")).toBe(-1);
  expect(sourceRow(file!, "oldLine", "6101")).toBe(-1);
  expect(sourceRow(file!, "oldLine", "")).toBe(-1);
});
