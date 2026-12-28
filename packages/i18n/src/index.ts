export const locales = ["en", "zh-CN"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale = "en";
export const storageKey = "kipivo.locale";

export function isLocale(value: unknown): value is Locale {
  return locales.some((locale) => value === locale);
}
