import { describe, expect, it } from "vitest";
import { changeKind, parseSplitDiff } from "./changes.js";

describe("changeKind", () => {
  it("distinguishes task outputs ignored by Git from untracked files", () => {
    expect(changeKind({ index: "?", work: "?", ignoredOutput: true })).toBe("ignored");
  });

  it("uses plain language for new files", () => {
    expect(changeKind({ index: "?", work: "?" })).toBe("added");
  });

  it("recognizes deletions in either Git column", () => {
    expect(changeKind({ index: "D", work: " " })).toBe("deleted");
    expect(changeKind({ index: " ", work: "D" })).toBe("deleted");
  });

  it("keeps all other states as changed", () => {
    expect(changeKind({ index: "M", work: " " })).toBe("modified");
    expect(changeKind({ index: "M", work: "M" })).toBe("modified");
  });
});

describe("parseSplitDiff", () => {
  it("keeps header-like content and pairs both end-of-file markers", () => {
    const marker = "\\ No newline at end of file";
    const rows = parseSplitDiff(
      ["--- a/x", "+++ b/x", "@@ -8 +12 @@", "--- old", marker, "+++ new", marker, ""].join("\n"),
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      leftNo: 8,
      leftText: "-- old",
      leftMarker: marker,
      rightNo: 12,
      rightText: "++ new",
      rightMarker: marker,
    });
  });

  it("resets coordinates across hunks and keeps missing newlines on the correct side", () => {
    const marker = "\\ No newline at end of file";
    const rows = parseSplitDiff(
      [
        "@@ -1 +2,2 @@",
        "-a",
        "+b",
        "+c",
        "@@ -9,2 +11,2 @@",
        " unchanged",
        "-old",
        marker,
        "+new",
      ].join("\n"),
    );
    expect(rows).toHaveLength(6);
    expect(rows[1]).toMatchObject({ leftNo: 1, rightNo: 2 });
    expect(rows[2]).toMatchObject({ leftKind: "empty", rightNo: 3 });
    expect(rows[4]).toMatchObject({ leftNo: 9, rightNo: 11 });
    expect(rows[5]).toMatchObject({ leftNo: 10, leftMarker: marker, rightNo: 12 });
    expect(rows[5]?.rightMarker).toBeUndefined();
  });

  it("pairs removed and added hunks side-by-side with line numbers", () => {
    const diff = [
      "--- a/app.ts",
      "+++ b/app.ts",
      "@@ -10,3 +10,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 20;",
      "+const c = 30;",
      " export { a, b };",
    ].join("\n");
    const rows = parseSplitDiff(diff);
    expect(rows[0]).toEqual({ kind: "hunk", hunk: "@@ -10,3 +10,4 @@" });
    expect(rows[1]).toMatchObject({
      kind: "pair",
      leftNo: 10,
      leftKind: "context",
      rightNo: 10,
      rightKind: "context",
    });
    expect(rows[2]).toMatchObject({
      kind: "pair",
      leftNo: 11,
      leftText: "const b = 2;",
      leftKind: "removed",
      rightNo: 11,
      rightText: "const b = 20;",
      rightKind: "added",
    });
    expect(rows[3]).toMatchObject({
      kind: "pair",
      leftKind: "empty",
      rightNo: 12,
      rightText: "const c = 30;",
      rightKind: "added",
    });
    expect(rows[4]).toMatchObject({
      kind: "pair",
      leftNo: 12,
      rightNo: 13,
      leftKind: "context",
    });
  });
});
