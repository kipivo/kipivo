import { expect, test } from "bun:test";
import { botLimitCode, errorCode } from "@kipivo/protocol";
import * as m from "../generated/messages.js";
import en from "../messages/en.json";
import zh from "../messages/zh.json";
import { actionErrorMessage, botLimitMessage, errorMessage } from "./errors";
import { localeForLanguageTag } from "./runtime";

test("English and Chinese catalogs compile every key and agree on parameters", () => {
  const enCatalog: Record<string, string> = en;
  const zhCatalog: Record<string, string> = zh;
  const compiled: Record<string, unknown> = m;
  expect(Object.keys(enCatalog).sort()).toEqual(Object.keys(zhCatalog).sort());
  for (const key of Object.keys(enCatalog)) {
    expect(typeof compiled[key]).toBe("function");
    expect(enCatalog[key]!.trim()).not.toBe("");
    expect(zhCatalog[key]!.trim()).not.toBe("");
    const placeholders = (text: string) =>
      [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    expect(placeholders(enCatalog[key]!)).toEqual(placeholders(zhCatalog[key]!));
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
  expect<string>(m.approvalNotificationBody({}, { locale: "en" })).toBe(
    "A Bot is waiting for your approval.",
  );
  expect<string>(m.approvalNotificationBody({}, { locale: "zh" })).toBe(
    "有一个 Bot 正在等待你的审批。",
  );
  expect<string>(m.botMessageTo({ name }, { locale: "en" })).toBe(`Message ${name}`);
  expect<string>(m.botMessageToPlaceholder({ name }, { locale: "en" })).toBe(`Message ${name}…`);
  expect<string>(m.botMessageTo({ name }, { locale: "zh" })).toBe(`给 ${name} 发消息`);
  expect<string>(m.botMessageToPlaceholder({ name }, { locale: "zh" })).toBe(`给 ${name} 发消息…`);
});

test("Bot spending and loop stops are readable in both languages", () => {
  for (const code of botLimitCode.options) {
    expect(botLimitMessage(code, "en")).not.toContain(code);
    expect(botLimitMessage(code, "zh")).not.toBe(botLimitMessage(code, "en"));
  }
});
