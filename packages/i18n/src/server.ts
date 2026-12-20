import { resolveRequestLocale } from "@voidmix/intl/server";
import { defaultLocale, locales, storageKey } from "./index.ts";

export function resolveLocale(request: Request) {
  return resolveRequestLocale(request, { locales, defaultLocale, storageKey });
}
