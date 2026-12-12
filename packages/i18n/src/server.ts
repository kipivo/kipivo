import { resolveRequestLocale } from "@voidmix/intl/server";
import { defaultLocale, locales, storageKey } from "./common.js";

export function resolveLocale(request: Request) {
  return resolveRequestLocale(request, { locales, defaultLocale, storageKey });
}
