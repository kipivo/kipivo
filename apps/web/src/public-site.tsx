import * as m from "@kipivo/i18n/messages";
import { isLocale, type Locale } from "@kipivo/i18n/runtime";
import { notFound } from "@tanstack/react-router";

export function parsePublicParams({ lang }: { lang: string }) {
  if (!isLocale(lang)) throw notFound();
  return { lang };
}

export function publicLocale(pathname: string) {
  const match = /^\/(en|zh)(?:\/docs)?\/?$/.exec(pathname);
  return isLocale(match?.[1]) ? match[1] : undefined;
}

const pathFor = (locale: Locale, docs = false) => `/${locale}${docs ? "/docs" : ""}`;
export function publicHead(locale: Locale, docs: boolean) {
  const title = docs ? m.publicDocsTitle({}, { locale }) : m.publicHeadline({}, { locale });
  const description = (docs ? m.publicDocsDescription : m.publicDescription)({}, { locale });
  return {
    meta: [{ title: `${title} · Kipivo` }, { name: "description", content: description }],
    links: [
      { rel: "canonical", href: pathFor(locale, docs) },
      ...(["en", "zh"] as const).map((language) => ({
        rel: "alternate",
        hrefLang: language,
        href: pathFor(language, docs),
      })),
      { rel: "alternate", hrefLang: "x-default", href: pathFor("en", docs) },
    ],
  };
}

export function PublicSite({ locale, docs }: { locale: Locale; docs?: boolean }) {
  const copy = (message: typeof m.publicDocsTitle) => message({}, { locale });
  const other = locale === "en" ? "zh" : "en";
  return (
    <div className="mx-auto grid min-h-dvh w-full max-w-5xl grid-rows-[auto_1fr_auto] px-5 sm:px-10">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line py-4">
        <a href={pathFor(locale)} className="font-semibold tracking-tight">
          Kipivo
        </a>
        <nav className="flex flex-wrap items-center gap-4 text-sm" aria-label={copy(m.publicNav)}>
          <a
            href={pathFor(locale, true)}
            aria-current={docs ? "page" : undefined}
            className="underline-offset-4 hover:underline aria-[current=page]:underline"
          >
            {copy(m.publicDocsTitle)}
          </a>
          <a
            href={pathFor(other, docs)}
            hrefLang={other}
            lang={other}
            className="text-muted-foreground underline-offset-4 hover:underline"
          >
            {other === "en" ? "English" : "简体中文"}
          </a>
        </nav>
      </header>
      {docs ? (
        <main id="main" tabIndex={-1} className="max-w-[70ch] py-12 sm:py-16">
          <h1 className="text-4xl font-semibold tracking-tight">{copy(m.publicDocsTitle)}</h1>
          <p className="mt-4 leading-relaxed text-muted-foreground">
            {copy(m.publicDocsDescription)}
          </p>
          <ol className="mt-9 grid list-decimal gap-7 ps-6">
            {(
              [
                [m.publicDocsConnect, m.publicDocsConnectDetail],
                [m.publicDocsStart, m.publicDocsStartDetail],
                [m.publicDocsReview, m.publicDocsReviewDetail],
              ] as const
            ).map(([heading, detail]) => (
              <li key={heading.name} className="ps-2 marker:font-mono">
                <h2 className="text-lg font-semibold">{copy(heading)}</h2>
                <p className="mt-1 leading-relaxed text-muted-foreground">{copy(detail)}</p>
              </li>
            ))}
          </ol>
        </main>
      ) : (
        <main id="main" tabIndex={-1} className="grid content-center gap-7 py-14 sm:py-24">
          <h1 className="max-w-[16ch] text-4xl leading-[1.06] font-semibold tracking-tight text-balance sm:text-6xl">
            {copy(m.publicHeadline)}
          </h1>
          <p className="max-w-[54ch] leading-relaxed text-muted-foreground sm:text-lg">
            {copy(m.publicDescription)}
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <a
              href="/sign-in"
              className="rounded-control bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              {copy(m.publicSignIn)}
            </a>
            <a href={pathFor(locale, true)} className="text-sm underline underline-offset-4">
              {copy(m.publicDocsTitle)}
            </a>
          </div>
        </main>
      )}
      <footer className="border-t border-line py-4 text-sm text-muted-foreground">Kipivo</footer>
    </div>
  );
}
