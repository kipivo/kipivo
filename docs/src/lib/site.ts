export const docsLanguages = ["en", "zh"] as const;
export type DocsLocale = (typeof docsLanguages)[number];

export function isDocsLocale(value: string | undefined): value is DocsLocale {
  return value === "en" || value === "zh";
}

export function docsOrigin() {
  const raw =
    (typeof process !== "undefined" ? process.env.KIPIVO_DOCS_URL : undefined) ||
    "https://docs.kipivo.com";
  const url = new URL(raw);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid KIPIVO_DOCS_URL");
  }
  return url.origin;
}

export function kipivoAppOrigin() {
  const raw =
    (typeof process !== "undefined" ? process.env.KIPIVO_PUBLIC_URL : undefined) ||
    "https://kipivo.com";
  const url = new URL(raw);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid KIPIVO_PUBLIC_URL");
  }
  return url.origin;
}

export function docPagePath(locale: DocsLocale, slugs: string[]) {
  return slugs.length > 0 ? `/${locale}/${slugs.join("/")}` : `/${locale}`;
}

export function buildDocsHead({
  locale,
  slugs,
  title,
  description,
  origin,
}: {
  locale: DocsLocale;
  slugs: string[];
  title: string;
  description?: string;
  origin: string;
}) {
  const fullTitle = `${title} · Kipivo Docs`;
  const canonicalPath = docPagePath(locale, slugs);
  const abs = (path: string) => new URL(path, origin).href;
  return {
    meta: [
      { title: fullTitle },
      ...(description ? [{ name: "description", content: description }] : []),
      { property: "og:title", content: fullTitle },
      ...(description ? [{ property: "og:description", content: description }] : []),
      { property: "og:url", content: abs(canonicalPath) },
    ],
    links: [
      { rel: "canonical", href: abs(canonicalPath) },
      ...docsLanguages.map((lang) => ({
        rel: "alternate",
        hrefLang: lang,
        href: abs(docPagePath(lang, slugs)),
      })),
      { rel: "alternate", hrefLang: "x-default", href: abs(docPagePath("en", slugs)) },
    ],
  };
}
