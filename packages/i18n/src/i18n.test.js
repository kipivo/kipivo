import { expect, test } from "bun:test";
import { errorCode } from "@kipivo/protocol";
import {
  actionErrorMessage,
  createI18n,
  errorMessage,
  localeForLanguageTag,
  translate,
} from "./index";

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

test("uses the platform language and interpolates the Bot name into localized copy", () => {
  expect(localeForLanguageTag("zh-CN")).toBe("zh");
  expect(localeForLanguageTag("ZH-Hans")).toBe("zh");
  expect(localeForLanguageTag("en-US")).toBe("en");
  expect(localeForLanguageTag("fr")).toBe("en");
  expect(localeForLanguageTag()).toBe("en");
  const name = "助手 {A}";
  const en = createI18n("en");
  const zh = createI18n("zh");
  expect(translate(en, "approval.notificationBody")).toBe("A Bot is waiting for your approval.");
  expect(translate(zh, "approval.notificationBody")).toBe("有一个 Bot 正在等待你的审批。");

  for (const i18n of [en, zh]) {
    i18n.setMessagesCompiler(() => {
      throw new Error("Composer copy must work without Lingui’s development compiler.");
    });
  }
  expect(translate(en, "bot.messageTo", { name })).toBe(`Message ${name}`);
  expect(translate(en, "bot.messageToPlaceholder", { name })).toBe(`Message ${name}…`);
  expect(translate(zh, "bot.messageTo", { name })).toBe(`给 ${name} 发消息`);
  expect(translate(zh, "bot.messageToPlaceholder", { name })).toBe(`给 ${name} 发消息…`);
});
