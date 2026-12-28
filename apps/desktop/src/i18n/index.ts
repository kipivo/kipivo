import { en, type Labels } from "./en.js";
import { zh } from "./zh-CN.js";

export type Locale = "zh-CN" | "en";
export type Theme = "system" | "light" | "dark";
export { en, zh, type Labels };

export const labels = (locale: Locale) => (locale === "zh-CN" ? zh : en);

export function errorKey(reason: unknown): keyof typeof en.errors {
  const message = reason instanceof Error ? reason.message : String(reason);
  return (
    (Object.keys(en.errors).find((k) => message.includes(k)) as
      | keyof typeof en.errors
      | undefined) ?? "UNKNOWN"
  );
}

export function localeFor(saved: string | null, language: string): Locale {
  if (saved === "en" || saved === "zh-CN") return saved;
  return language.startsWith("zh") ? "zh-CN" : "en";
}

export function preferred(key: string) {
  try {
    return localStorage.getItem("kipivo." + key);
  } catch {
    return null;
  }
}

export function savePreference(key: string, value: string) {
  try {
    localStorage.setItem("kipivo." + key, value);
  } catch {
    /* The current window still follows the selected preference. */
  }
}
