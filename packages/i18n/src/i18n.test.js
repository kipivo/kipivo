import { expect, test } from "bun:test";
import { errorCode } from "@kipivo/protocol";
import { actionErrorMessage, createI18n, errorMessage } from "./index";

test("each protocol error has a readable English and Chinese message", () => {
  const en = createI18n();
  const zh = createI18n("zh");
  for (const code of errorCode.options) {
    const source = errorMessage(en, code);
    const translated = errorMessage(zh, code);
    expect(source).not.toContain(code);
    expect(translated).not.toBe(source);
    expect(actionErrorMessage(zh, { code: "RPC_ERROR", data: { code } })).toBe(translated);
  }
  expect(actionErrorMessage(en, new Error("Internal exception"))).not.toContain(
    "Internal exception",
  );
});
