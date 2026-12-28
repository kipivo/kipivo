import { expect, test } from "vitest";
import { errorKey, labels, localeFor } from "./index.js";

test("a saved desktop choice wins over the system language", () => {
  expect(localeFor("en", "zh-Hans-CN")).toBe("en");
  expect(localeFor("zh-CN", "en-US")).toBe("zh-CN");
  expect(localeFor(null, "zh-Hans-CN")).toBe("zh-CN");
  expect(localeFor("invalid", "en-GB")).toBe("en");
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
