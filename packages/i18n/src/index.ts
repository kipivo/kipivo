import { errorCode, type ErrorCode } from "@kipivo/protocol";
import { setupI18n, type I18n, type MessageDescriptor } from "@lingui/core";
import { messages as en, type MessageKey } from "./locales/en/messages";
import { messages as zh } from "./locales/zh/messages";

export type { MessageKey } from "./locales/en/messages";
export const supportedLocales = ["en", "zh"] as const;
export type Locale = (typeof supportedLocales)[number];
export const sourceLocale: Locale = "en";

export function createI18n(locale: Locale = sourceLocale) {
  return setupI18n({ locale, messages: { en, zh: { ...en, ...zh } } });
}

export function localeForLanguageTag(languageTag?: string): Locale {
  return languageTag?.toLowerCase().split("-")[0] === "zh" ? "zh" : sourceLocale;
}

export function translate(i18n: I18n, key: MessageKey, values?: MessageDescriptor["values"]) {
  const source = en[key];
  return i18n._({ id: key, message: typeof source === "string" ? source : undefined, values });
}

export function errorMessage(i18n: I18n, code: ErrorCode) {
  return translate(i18n, `error.${code}`);
}

export function actionErrorMessage(i18n: I18n, error: unknown) {
  if (typeof error === "object" && error && "data" in error) {
    const data = error.data;
    if (typeof data === "object" && data && "code" in data) {
      const result = errorCode.safeParse(data.code);
      if (result.success) return errorMessage(i18n, result.data);
    }
  }
  return translate(i18n, "error.unknown");
}

export { describeRunEvent, runTimelineCopy, type RunTimelineEntry } from "./run-event";
