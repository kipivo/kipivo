import * as m from "@kipivo/i18n/messages";
import { isLocale, type Locale } from "@kipivo/i18n/runtime";
import { notFound } from "@tanstack/react-router";

import { PublicFooter } from "./public-footer";
import { pathFor, type PublicPage } from "./public-seo";

export function parsePublicParams({ lang }: { lang: string }) {
  if (!isLocale(lang)) throw notFound();
  return { lang };
}

export function PublicSite({
  locale,
  page = "home",
  origin,
  androidApkUrl,
}: {
  locale: Locale;
  page?: PublicPage;
  origin?: string;
  androidApkUrl?: string;
}) {
  const docs = page === "docs";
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
            href={pathFor(locale, "docs")}
            aria-current={docs ? "page" : undefined}
            className="underline-offset-4 hover:underline aria-[current=page]:underline"
          >
            {copy(m.publicDocsTitle)}
          </a>
          <a
            href={pathFor(other, page)}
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
                [m.publicDocsAccount, m.publicDocsAccountDetail],
                [m.publicDocsCli, m.publicDocsCliDetail],
                [m.publicDocsStart, m.publicDocsStartDetail],
                [m.publicDocsReview, m.publicDocsReviewDetail],
                [m.publicDocsAndroid, m.publicDocsAndroidDetail],
              ] as const
            ).map(([heading, detail]) => (
              <li key={heading.name} className="ps-2 marker:font-mono">
                <h2 className="text-lg font-semibold">{copy(heading)}</h2>
                <p className="mt-1 leading-relaxed text-muted-foreground">{copy(detail)}</p>
                {heading === m.publicDocsCli && (
                  <pre className="mt-3 overflow-x-auto rounded-control bg-panel p-3 text-sm">
                    <code>{`kipivo login --api ${origin ?? "https://next.kipivo.com"}\nkipivo link\nkipivo daemon`}</code>
                  </pre>
                )}
                {heading === m.publicDocsAndroid && androidApkUrl && (
                  <a
                    className="mt-2 inline-block underline underline-offset-4"
                    href={androidApkUrl}
                  >
                    {copy(m.publicDocsAndroidDownload)}
                  </a>
                )}
              </li>
            ))}
          </ol>
        </main>
      ) : page === "privacy" || page === "terms" ? (
        <main
          id="main"
          tabIndex={-1}
          className="grid max-w-[70ch] content-start gap-5 py-12 leading-relaxed sm:py-16"
        >
          <h1 className="text-4xl font-semibold tracking-tight">
            {copy(page === "privacy" ? m.publicPrivacyTitle : m.publicTermsTitle)}
          </h1>
          {(page === "privacy"
            ? [m.publicPrivacyIntro, m.publicPrivacyProcessing, m.publicPrivacyDeletion]
            : [m.publicTermsIntro, m.publicTermsService, m.publicTermsEnd]
          ).map((message) => (
            <p key={message.name}>{copy(message)}</p>
          ))}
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
            <a href={pathFor(locale, "docs")} className="text-sm underline underline-offset-4">
              {copy(m.publicDocsTitle)}
            </a>
          </div>
        </main>
      )}
      <PublicFooter locale={locale} />
    </div>
  );
}
