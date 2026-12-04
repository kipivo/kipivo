import { parseUnifiedDiff } from "@kipivo/protocol";
import { expect, test } from "bun:test";

const patch = (...lines: string[]) => `${lines.join("\n")}\n`;

test("counts change lines that look like file headers and tracks both hunk coordinates", () => {
  const [file] = parseUnifiedDiff(
    patch(
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -5,2 +7,3 @@ function demo",
      " same",
      "--- a/fake",
      "+++ b/fake",
      "+extra",
      "\\ No newline at end of file",
      "@@ -15 +18 @@",
      "-old",
      "+new",
    ),
  );
  expect(file).toMatchObject({
    oldPath: "src/a.ts",
    newPath: "src/a.ts",
    additions: 3,
    deletions: 2,
  });
  expect(file?.hunks).toEqual([
    { oldStart: 5, oldCount: 2, newStart: 7, newCount: 3, start: 3, end: 9 },
    { oldStart: 15, oldCount: 1, newStart: 18, newCount: 1, start: 9, end: 12 },
  ]);
  expect(file?.lines[4]).toEqual({ text: " same", kind: "context", oldLine: 5, newLine: 7 });
  expect(file?.lines[5]).toEqual({ text: "--- a/fake", kind: "deletion", oldLine: 6 });
  expect(file?.lines[6]).toEqual({ text: "+++ b/fake", kind: "addition", newLine: 8 });
});

test("preserves unicode, spaces, extended headers, binary patches and truncated hunks", () => {
  const files = parseUnifiedDiff(
    patch(
      'diff --git "a/old\\040name\\303\\251" "b/na\\tme\\303\\251"',
      'rename from "old name\\303\\251"',
      'rename to "na\\tme\\303\\251"',
      "diff --git a/folder b/with spaces b/folder b/with spaces",
      "GIT binary patch",
      "literal 9",
      "J0000000",
      "diff --git a/deleted b/deleted",
      "deleted file mode 100644",
      "--- a/deleted",
      "+++ /dev/null",
      "@@ -1,4 +0,0 @@",
      "-available",
    ),
  );
  expect(
    files.map(({ oldPath, newPath, additions, deletions }) => ({
      oldPath,
      newPath,
      additions,
      deletions,
    })),
  ).toEqual([
    { oldPath: "old nameé", newPath: "na\tmeé", additions: 0, deletions: 0 },
    {
      oldPath: "folder b/with spaces",
      newPath: "folder b/with spaces",
      additions: 0,
      deletions: 0,
    },
    { oldPath: "deleted", newPath: null, additions: 0, deletions: 1 },
  ]);
  expect(files[1]?.lines.at(-1)?.text).toBe("J0000000");
  expect(files[2]?.lines.at(-1)?.oldLine).toBe(1);
});

test("parses standalone unified patches with timestamps, repeated file headers, and empty changes", () => {
  const files = parseUnifiedDiff(
    patch(
      "--- /dev/null\tdate",
      "+++ first\tdate",
      "@@ -0,0 +1 @@",
      "+first",
      "--- second\tdate",
      "+++ /dev/null\tdate",
      "@@ -1 +0,0 @@",
      "-second",
    ),
  );
  expect(files.map((file) => [file.oldPath, file.newPath])).toEqual([
    [null, "first"],
    ["second", null],
  ]);
  expect(parseUnifiedDiff("")).toEqual([]);
});
