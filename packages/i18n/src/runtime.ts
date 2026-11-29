import {
  baseLocale,
  getLocale,
  isLocale,
  locales,
  setLocale as setDefaultLocale,
  type Locale,
} from "../generated/runtime.js";

export { baseLocale, getLocale, isLocale, locales, type Locale };

export function setLocale(locale: Locale) {
  return setDefaultLocale(locale, { reload: false });
}

export function localeForLanguageTag(languageTag?: string): Locale {
  return languageTag?.toLowerCase().split("-")[0] === "zh" ? "zh" : baseLocale;
}
