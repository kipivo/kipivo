import { describe, expect, it } from "vitest";
import {
  csvRecords,
  csvSelection,
  diffCoordinates,
  diffReference,
  documentKind,
  preserveSource,
  replaceCell,
  searchLiteral,
  taskMarker,
  textLines,
  toggleCheckbox,
} from "./file-format.js";

describe("document coordinates", () => {
  it("counts CSV and existing citations together, including hidden rows and no duplicates", () => {
    const rows = csvRecords('Item,Note\nA,"one\ntwo"\nB,3\nC,4')!;
    const file = { path: "one.csv", version: "v1" };
    const other = { ...file, path: "other.txt", start: 0, end: 0 };
    const first = csvSelection(file, rows, [1], [other]);
    expect(first).toEqual({ selected: [{ ...file, start: 2, end: 3, header: 1 }], count: 2 });
    const combined = csvSelection(file, rows, [3, 1], [other, ...first.selected]);
    expect(combined.count).toBe(3);
    expect(combined.selected.map((row) => row.start)).toEqual([2, 5]);
  });

  it("highlights literals at the original UTF-16 position after case folding", () => {
    const prefix = "İ界💬".repeat(80);
    const term = "ΤΕΛΟΣ [a+b].*";
    const match = searchLiteral("τελος [a+b].*").exec(prefix + term);
    expect(match?.index).toBe(prefix.length);
    expect(match?.[0]).toBe(term);
    expect(searchLiteral("a.b").test("acb")).toBe(false);
  });

  it("preserves untouched bytes in a filtered, quoted, multiline record", () => {
    const source =
      '\uFEFFItem,Note,Amount\r\nVenue,"OK",1830\r\nTrain,"line 1,\r\nline ""2""",1100\r\n';
    const rows = csvRecords(source)!;
    expect(rows.map((row) => [row.index, row.start, row.end])).toEqual([
      [0, 1, 1],
      [1, 2, 2],
      [2, 3, 4],
    ]);
    const train = rows[2]!;
    expect(train.cells[1]?.value).toBe('line 1,\r\nline "2"');
    expect(replaceCell(source, train.cells[2]!, "1080")).toBe(source.replace("1100", "1080"));
    expect(replaceCell(source, train.cells[1]!, train.cells[1]!.value)).toBe(source);
    const updated = replaceCell(source, train.cells[0]!, 'A "quote",\nname');
    expect(updated).toContain('"A ""quote"",\r\nname"');
    expect(csvRecords(updated)![2]!.cells[0]!.value).toBe('A "quote",\r\nname');
  });
  it("preserves empty columns, blank records and the absence of a final newline", () => {
    const rows = csvRecords("A,B,\n\nx,,")!;
    expect(rows.map((row) => row.cells.map((cell) => cell.value))).toEqual([
      ["A", "B", ""],
      [""],
      ["x", "", ""],
    ]);
    expect(replaceCell("A,B,\n\nx,,", rows[2]!.cells[2]!, "y")).toBe("A,B,\n\nx,,y");
  });
  it("falls back to text for ambiguous or excessive CSV", () => {
    for (const invalid of [
      '"a',
      'a"b',
      '"a"x',
      "a\rb",
      ", ".repeat(162),
      "",
      ("1,".repeat(119) + "1\n").repeat(140),
    ])
      expect(csvRecords(invalid)).toBeUndefined();
  });
  it("only changes the requested Markdown task", () => {
    const source = "\uFEFF- [ ] task\r\n  * [X] done\r\nordinary [ ]\n";
    expect(toggleCheckbox(source, 1)).toBe(source.replace("[ ]", "[x]"));
    expect(toggleCheckbox(source, 2)).toBe(source.replace("[X]", "[ ]"));
    expect(toggleCheckbox(source, 3)).toBe(source);
    expect(toggleCheckbox(source, 4)).toBe(source);
  });
  it("keeps BOM and newline conventions across textarea normalization", () => {
    expect(preserveSource("\uFEFFone\r\ntwo\r\n", "one\nchanged\nthree\n")).toBe(
      "\uFEFFone\r\nchanged\r\nthree\r\n",
    );
    expect(textLines("a\r\n\r\nb\n")).toEqual(["a", "", "b"]);
    expect(documentKind("Users/名单.CSV")).toBe("csv");
    expect(documentKind("code.ts")).toBe("source");
  });
  it("edits the parsed marker in quoted and nested tasks without touching prose", () => {
    const source = "\uFEFF> - [x] Quoted task\r\n> > 4. [ ] nested [x]\r\n> prose [x]\r\n";
    expect(taskMarker(source.split("\n")[0]!, 3)?.checked).toBe(true);
    expect(toggleCheckbox(source, 1, 3)).toBe(source.replace("[x] Quoted", "[ ] Quoted"));
    expect(toggleCheckbox(source, 2, 5)).toBe(source.replace("[ ] nested", "[x] nested"));
    expect(toggleCheckbox(source, 3)).toBe(source);
    expect(toggleCheckbox(source, 1, 1)).toBe(source);
    expect(taskMarker("- [ ]hidden")).toBeUndefined();
  });
  it("anchors a headerless hunk from its first edit and ignores file metadata", () => {
    const diff = "@@ -4,2 +7,2 @@\n--- old\n+++ new\n shared\n\\ No newline at end of file";
    const rows = diffCoordinates(diff);
    expect(rows[1]).toMatchObject({ side: "before", line: 4, style: "removed" });
    expect(rows[2]).toMatchObject({ side: "after", line: 7, style: "added" });
    expect(rows[3]).toMatchObject({ beforeLine: 5, line: 8 });
    expect(diffReference(rows[4]!, "x", "version")).toBeUndefined();
    const metadata = diffCoordinates("diff --git a/x b/x\nindex old..new\n--- a/x\n+++ b/x");
    expect(metadata.every((row) => row.style === "file-label" && !row.side)).toBe(true);
  });
  it("maps additions and deletions to their correct side across hunks", () => {
    const diff =
      "--- a/x\n+++ b/x\n@@ -0,0 +1,2 @@\n+one\n+two\n@@ -20,3 +22,2 @@\n context\n---content\n-old\n+++content\n\\ No newline at end of file\n";
    const marks = diffCoordinates(diff)
      .map((row) => diffReference(row, "x", "version", "copy"))
      .filter(Boolean);
    expect(marks.map((ref) => [ref?.side, ref?.start])).toEqual([
      ["after", 1],
      ["after", 2],
      ["after", 22],
      ["before", 21],
      ["before", 22],
      ["after", 23],
    ]);
    expect(marks[0]).toMatchObject({ path: "x", taskId: "copy", version: "version", end: 1 });
  });
});
