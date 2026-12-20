import { resolveLocale } from "@kipivo/i18n/server";
import { appendResponseHeader, getRequest } from "@tanstack/react-start/server";

export function readRequestLocale() {
  const { locale, vary } = resolveLocale(getRequest());
  if (vary) appendResponseHeader("Vary", vary);
  return locale;
}
