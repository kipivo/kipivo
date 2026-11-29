import { baseLocale, isLocale, type Locale } from "@kipivo/i18n/runtime";
import { extractLocaleFromHeader } from "@kipivo/i18n/server";
import { createServerFn } from "@tanstack/react-start";
import { getCookie, getRequest, setResponseHeader } from "@tanstack/react-start/server";

const localeCookie = "kipivo_locale";

export const requestLocale = createServerFn().handler(() => {
  // The locale comes from the current request and is serialized in router loader data.
  const match = /^\/(en|zh)(?:\/(?:docs|privacy|terms))?\/?$/.exec(
    new URL(getRequest().url).pathname,
  );
  if (isLocale(match?.[1])) return match[1];
  setResponseHeader("Vary", "Cookie, Accept-Language");
  const saved = getCookie(localeCookie);
  return isLocale(saved) ? saved : (extractLocaleFromHeader(getRequest()) ?? baseLocale);
});

export function saveLocale(locale: Locale) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${localeCookie}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}
