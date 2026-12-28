import { describe, expect, it } from "vitest";
import { projectPrefix, retainWork, withinWorkLimit } from "./project-work.js";

const saved = { epoch: 4, projectId: "A", history: true };
const privateA = { ...saved, history: false };
const privateB = { ...privateA, projectId: "B" };
const draft = projectPrefix(4, "A") + '"draft"';
const edit = projectPrefix(4, "A") + "notes.txt";
const other = projectPrefix(4, "B") + "notes.txt";
const third = projectPrefix(4, "A\nB") + "notes.txt";
const records = new Map([
  [draft, "unsent"],
  [edit, "local change"],
  [other, "other project"],
  [third, "third project"],
]);

describe("unsaved work across projects", () => {
  it("keeps existing buffers when deleting history, cancelling or losing a folder", () => {
    expect(retainWork(records, saved, privateA)).toBe(records);
    expect(retainWork(records, privateA, privateA)).toBe(records);
    expect(retainWork(records, privateA, { ...privateA, projectId: "" })).toBe(records);
    expect(retainWork(records, saved, { ...saved, projectId: "B" })).toBe(records);
  });

  it("clears only work from the private project that was left", () => {
    const remaining = retainWork(records, privateA, privateB);
    expect([...remaining.keys()]).toEqual([other, third]);
    const returned = retainWork(remaining, privateB, privateA);
    expect([...returned.keys()]).toEqual([third]);
    expect(records.size).toBe(4);
  });

  it("clears all buffers on an account change, even in the same folder", () => {
    expect(retainWork(records, saved, { ...saved, epoch: 5 }).size).toBe(0);
    expect(retainWork(records, privateA, { ...privateB, epoch: 5 }).size).toBe(0);
    expect(projectPrefix(4, "A")).not.toBe(projectPrefix(5, "A"));
  });

  it("counts both drafts and edits against a shared text and record limit", () => {
    const half = { count: 128, units: 8 * 1024 * 1024 };
    expect(withinWorkLimit(half, half)).toBe(true);
    expect(withinWorkLimit(half, { ...half, count: 129 })).toBe(false);
    expect(withinWorkLimit({ ...half, units: half.units + 1 }, half)).toBe(false);
  });
});
