import { expect, test } from "bun:test";
import { errorCode } from "@kipivo/protocol";
import * as m from "../generated/messages.js";
import en from "../messages/en.json";
import zh from "../messages/zh.json";
import { translate } from "./copy";
import { actionErrorMessage, errorMessage } from "./errors";
import { localeForLanguageTag } from "./runtime";

test("English and Chinese catalogs compile every key and agree on parameters", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  for (const key of Object.keys(en)) {
    expect(typeof m[key]).toBe("function");
    expect(en[key].trim()).not.toBe("");
    expect(zh[key].trim()).not.toBe("");
    const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    expect(placeholders(en[key])).toEqual(placeholders(zh[key]));
  }
});

test("each protocol error has a readable English and Chinese message", () => {
  for (const code of errorCode.options) {
    const source = errorMessage(code, "en");
    const translated = errorMessage(code, "zh");
    expect(source).not.toContain(code);
    expect(translated).not.toBe(source);
    expect(actionErrorMessage({ code: "RPC_ERROR", data: { code } }, "zh")).toBe(translated);
  }
  expect(actionErrorMessage(new Error("Internal exception"), "en")).not.toContain(
    "Internal exception",
  );
});

test("uses the platform language and interpolates the Bot name into compiled copy", () => {
  expect(localeForLanguageTag("zh-CN")).toBe("zh");
  expect(localeForLanguageTag("ZH-Hans")).toBe("zh");
  expect(localeForLanguageTag("en-US")).toBe("en");
  expect(localeForLanguageTag("fr")).toBe("en");
  expect(localeForLanguageTag()).toBe("en");
  const name = "助手 {A}";
  expect(m.approvalNotificationBody({}, { locale: "en" })).toBe(
    "A Bot is waiting for your approval.",
  );
  expect(m.approvalNotificationBody({}, { locale: "zh" })).toBe("有一个 Bot 正在等待你的审批。");
  expect(translate("en", "bot.messageTo", { name })).toBe(`Message ${name}`);
  expect(translate("en", "bot.messageToPlaceholder", { name })).toBe(`Message ${name}…`);
  expect(translate("zh", "bot.messageTo", { name })).toBe(`给 ${name} 发消息`);
  expect(translate("zh", "bot.messageToPlaceholder", { name })).toBe(`给 ${name} 发消息…`);
});
