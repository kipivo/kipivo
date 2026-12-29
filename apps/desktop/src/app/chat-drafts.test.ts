import { describe, expect, it } from "vitest";
import type { AccountInfo, Chat, FileReference } from "../bindings.gen.js";
import { en, zh } from "../i18n/index.js";
import {
  blankDraft,
  draftKey,
  hasDraft,
  insertPrompt,
  mentionAt,
  mergeReferences,
  moveDraft,
  referenceKey,
  referenceLabel,
  remainingPrompt,
} from "./chat-drafts.js";
import { settingResults } from "./setting-search.js";

const account: AccountInfo = {
  epoch: 1,
  name: "",
  email: "",
  origin: "",
  status: "local",
  hasLocalHistory: false,
  hasLocalTasks: false,
  code: "",
  expires: 0,
  next: 0,
  note: "",
};
const active: Chat = { threadId: "thread", id: 1, updated: 0, title: "", label: "", source: "" };
const ref: FileReference = { path: "收据/预算.csv", version: "abc", start: 3, end: 4, header: 1 };
const state = { account, projectId: "folder-a", active };
describe("private chat drafts", () => {
  it("isolates equal titles and recycled handles without losing restored chat identity", () => {
    const id = draftKey(state);
    expect(draftKey(state, { ...active, id: 42 })).toBe(id);
    expect(draftKey(state, { ...active, threadId: "other" })).not.toBe(id);
    expect(draftKey({ ...state, account: { ...account, epoch: 2 } })).not.toBe(id);
    expect(draftKey({ ...state, projectId: "folder-b" })).not.toBe(id);
  });
  it("restores cursor, reference and text together and leaves other drafts intact", () => {
    const original = { ...blankDraft, text: "estimate", references: [ref], start: 2, end: 5 };
    const records = new Map([
      ["before", original],
      ["other", { ...blankDraft, text: "hello" }],
    ]);
    const result = moveDraft(records, "before", "after");
    expect(result.get("after")).toEqual(original);
    expect(result.has("before")).toBe(false);
    expect(result.get("other")?.text).toBe("hello");
    expect(hasDraft({ ...blankDraft, references: [ref] })).toBe(true);
    expect(hasDraft({ ...blankDraft, comments: [{ ref, note: "fix" }] })).toBe(true);
    expect(hasDraft(blankDraft)).toBe(false);
  });
  it("recognizes only the mention ending at the caret", () => {
    expect(mentionAt("帮我看 @收据/预算 其他", 10)).toEqual({
      query: "收据/预算",
      start: 4,
      end: 10,
    });
    expect(mentionAt("a@b.com", 7)).toBeUndefined();
    expect(mentionAt("x\\n@f", 4)).toBeUndefined();
    expect(mentionAt("x\n@f", 4)).toEqual({ query: "f", start: 2, end: 4 });
  });
  it("appends to a draft with its files or replaces it without stale attachments", () => {
    const draft = {
      ...blankDraft,
      text: "my notes",
      references: [ref],
      costs: { [referenceKey(ref)]: 19 },
      comments: [{ ref, note: "review" }],
    };
    const added = insertPrompt(draft, "prompt", true);
    expect(added).toEqual({ ...draft, text: "my notes\nprompt", start: 15, end: 15 });
    expect(insertPrompt(draft, "prompt", false)).toEqual({
      ...blankDraft,
      text: "prompt",
      start: 6,
      end: 6,
      comments: draft.comments,
    });
    expect(draft.text).toBe("my notes");
    expect(insertPrompt({ ...draft, text: "" }, "prompt", true).references).toEqual([ref]);
  });
  it("counts reference envelopes once, patch instructions and Unicode code points", () => {
    const limits = { total: 100, patch: 17, header: 21, references: 12 };
    const second = { ...ref, start: 5, end: 5 };
    const draft = {
      text: "  \u0085中🪄 \t",
      references: [ref, second],
      costs: { [referenceKey(ref)]: 37, [referenceKey(second)]: 23 },
    };
    expect(remainingPrompt(limits, draft, false)).toBe(17);
    expect(remainingPrompt(limits, draft, true)).toBe(0);
    expect(remainingPrompt(limits, { ...draft, text: "中🪄字" }, true)).toBe(-1);
    expect(remainingPrompt(limits, { ...draft, costs: {} }, false)).toBeLessThan(0);
    expect(remainingPrompt(limits, { ...draft, references: [] }, false)).toBe(98);
  });
  it("deduplicates an exact reference while keeping versions and sides separate", () => {
    const versions = mergeReferences(
      [ref],
      [ref, { ...ref, version: "new" }, { ...ref, side: "before" }, { ...ref, side: "after" }],
    );
    expect(versions).toHaveLength(4);
    expect(referenceLabel(ref)).toBe("收据/预算.csv:3–4");
  });
  it("searches concrete settings in both languages", () => {
    expect(settingResults(zh, "theme")[0]).toMatchObject({ target: "theme", label: zh.theme });
    expect(settingResults(en, "字号")[0]?.target).toBe("terminalFontSize");
    expect(settingResults(en, "deepseek")[0]?.panel).toBe("account");
    expect(settingResults(zh, "")).toEqual([]);
  });
});
