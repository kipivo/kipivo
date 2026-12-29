import { assertMessageCatalogParity, flattenCatalog } from "@voidmix/intl/audit";
import { expect, test } from "vitest";
import desktopEn from "../../../../locales/en/desktop.json" with { type: "json" };
import desktopZh from "../../../../locales/zh-CN/desktop.json" with { type: "json" };
import { en, errorKey, labels, languageNames, localeFor, zh } from "./index.js";

test("desktop messages keep ICU arguments and literal task variables in both languages", () => {
  // Represent the task template tokens as separate parameters only during the audit.
  function messages(catalog: typeof desktopEn) {
    return Object.fromEntries(
      Array.from(flattenCatalog(catalog), ([key, text]) => [
        key,
        text
          .replace(/\{\{(project|date)\}\}/g, "{task_$1}")
          .replaceAll("$ARGUMENTS", "{task_arguments}"),
      ]),
    );
  }
  assertMessageCatalogParity(messages(desktopEn), messages(desktopZh), "en", "zh-CN");
});

test("a saved desktop choice wins over the system language", () => {
  expect(localeFor("en", "zh-Hans-CN")).toBe("en");
  expect(localeFor("zh-CN", "en-US")).toBe("zh-CN");
  expect(localeFor(null, "zh-Hans-CN")).toBe("zh-CN");
  expect(localeFor("invalid", "en-GB")).toBe("en");
  expect(localeFor("constructor", "zh-TW")).toBe("zh-CN");
  expect(languageNames).toEqual({ "zh-CN": "简体中文", en: "English" });
});

test("shared labels keep desktop-specific file and account actions distinct", () => {
  expect([en.files.edit, en.edit, en.signOut]).toEqual([
    "Edit",
    "Save a file",
    "Sign out of desktop",
  ]);
  expect([zh.files.edit, zh.edit, zh.signOut]).toEqual(["编辑", "保存文件", "退出桌面账号"]);
  for (const t of [en, zh]) {
    expect(t.planner.edit).toBe(t.files.edit);
    expect(t.groupAccount).toBe(t.account);
    expect(t.inspectorModel).toBe(t.model);
  }
});

test("desktop messages format counts, zero states and plural forms for each locale", () => {
  const counts = [0, 1, 1200];
  expect(counts.map(en.savedConnectionCount)).toEqual(["None saved", "1 saved", "1200 saved"]);
  expect(counts.map(zh.savedConnectionCount)).toEqual([
    "尚未添加",
    "已保存 1 个",
    "已保存 1200 个",
  ]);
  expect(counts.map(en.codeLines)).toEqual(["0 lines", "1 line", "1200 lines"]);
  expect(counts.map(zh.codeLines)).toEqual(["0 行", "1 行", "1200 行"]);
  expect(en.files.toDraft(1)).toBe("Draft with 1 comment");
  expect(en.files.toDraft(2)).toBe("Draft with 2 comments");
  expect(zh.files.toDraft(2)).toBe("将 2 条备注加入草稿");
  expect(en.autoWritesMore(15)).toBe("+15 more files");
  expect(zh.autoWritesMore(15)).toBe("另有 15 个文件");
});

test("file references retain ungrouped numbers and collapse single-line ranges", () => {
  for (const t of [en, zh]) {
    const { files } = t;
    expect(files.lines(1234, 1234)).toBe(files.line(1234));
    for (const render of [
      files.remaining,
      files.overBudget,
      files.hiddenRecords,
      files.line,
      files.column,
      files.record,
      files.selectedRecords,
      files.recordLimit,
    ]) {
      expect(render(1234)).toContain("1234");
    }
  }
  expect(en.files.lines(1200, 1234)).toBe("Lines 1200–1234");
  expect(zh.files.lines(1200, 1234)).toBe("第 1200–1234 行");
  expect(en.files.records(5, 1234)).toBe("5 of 1234");
  expect(zh.files.records(5, 1234)).toBe("5 / 1234 条");
});

test("schedule intervals are formatted without consuming literal task variables", () => {
  expect(en.planner.everyMinutes(15)).toBe("Every 15 min");
  expect(zh.planner.everyMinutes(15)).toBe("每 15 分钟");
  for (const { planner } of [en, zh]) {
    expect(planner.arguments).toContain("$ARGUMENTS");
    expect(planner.reportGoal).toContain("{{date}}");
    expect(planner.reportGoal).toContain("{{project}}");
  }
});

test("desktop renders public error codes in either language without diagnostics", () => {
  expect(labels("zh-CN").errors.STOPPED).toBe("已停止回复");
  expect(labels("zh-CN").errors.STOPPED).not.toBe(labels("en").errors.STOPPED);
  for (const locale of ["en", "zh-CN"] as const) {
    const { errors } = labels(locale);
    for (const code of Object.keys(errors)) {
      const key = errorKey(new Error("IPC: " + code));
      expect(key).toBe(code);
      expect(errors[key].trim()).not.toBe("");
    }
    for (const cause of [
      null,
      "path/to/private/file",
      new Error("unknown provider text"),
      "constructor",
      "__proto__",
    ]) {
      expect(errorKey(cause)).toBe("UNKNOWN");
    }
  }
});
