import * as m from "@kipivo/i18n/messages";
import { createServerFn } from "@tanstack/react-start";
import type { Locale } from "@kipivo/i18n/runtime";

export const publicPages = ["home", "docs", "privacy", "terms"] as const;
export const publicLanguages = ["en", "zh"] as const;
export type PublicPage = (typeof publicPages)[number];
export const pathFor = (locale: Locale, page: PublicPage = "home") =>
  `/${locale}${page === "home" ? "" : `/${page}`}`;

export function publicOrigin() {
  const url = new URL(
    process.env.KIPIVO_PUBLIC_URL || process.env.BETTER_AUTH_URL || "https://next.kipivo.com",
  );
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw new Error("Invalid public Web URL");
  return url.origin;
}
export const loadPublicSettings = createServerFn().handler(() => {
  const origin = publicOrigin();
  const configured = process.env.KIPIVO_ANDROID_APK_URL;
  const url = configured ? URL.parse(configured) : null;
  const androidApkUrl =
    url?.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      ? url.href
      : undefined;
  return { origin, androidApkUrl };
});

export function publicHead(locale: Locale, page: PublicPage, origin?: string) {
  const copy = {
    home: [m.publicHeadline, m.publicDescription],
    docs: [m.publicDocsTitle, m.publicDocsDescription],
    privacy: [m.publicPrivacyTitle, m.publicPrivacyIntro],
    terms: [m.publicTermsTitle, m.publicTermsIntro],
  } as const;
  const [heading, summary] = copy[page];
  const title = `${heading({}, { locale })} · Kipivo`;
  const description = summary({}, { locale });
  const url = (path: string) => (origin ? new URL(path, origin).href : path);
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:image", content: url("/social.png") },
      { property: "og:url", content: url(pathFor(locale, page)) },
    ],
    links: [
      { rel: "canonical", href: url(pathFor(locale, page)) },
      ...publicLanguages.map((language) => ({
        rel: "alternate",
        hrefLang: language,
        href: url(pathFor(language, page)),
      })),
      { rel: "alternate", hrefLang: "x-default", href: url(pathFor("en", page)) },
    ],
  };
}
