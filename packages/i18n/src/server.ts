import { resolveRequestLocale } from "@voidmix/intl/server";
import { defaultLocale, locales, storageKey } from "./common.js";

export function resolveLocale(request: Request) {
  return resolveRequestLocale(request, { locales, defaultLocale, storageKey });
}

export function loadRequestLocale(
  request: Request,
  setHeader: (name: "Vary", value: string) => void,
) {
  const { locale, vary } = resolveLocale(request);
  if (vary) setHeader("Vary", vary);
  return locale;
}
