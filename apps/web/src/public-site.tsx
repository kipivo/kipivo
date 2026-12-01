import * as m from "@kipivo/i18n/messages";
import { isLocale, type Locale } from "@kipivo/i18n/runtime";
import type { ReactNode } from "react";
import { notFound } from "@tanstack/react-router";

import { PublicCommands } from "./public-commands";
import { PublicProof } from "./public-proof";
import { PublicFooter } from "./public-footer";
import { docsUrlFor, pathFor, type PublicPage } from "./public-seo";

export function parsePublicParams({ lang }: { lang: string }) {
  if (!isLocale(lang)) throw notFound();
  return { lang };
}

export function PublicSite({
  locale,
  page = "home",
  origin,
  docsOrigin,
  androidApkUrl,
  signIn,
}: {
  locale: Locale;
  page?: PublicPage;
  origin?: string;
  docsOrigin?: string;
  androidApkUrl?: string;
  signIn?: ReactNode;
}) {
  const copy = (message: typeof m.publicDocsTitle) => message({}, { locale });
  const other = locale === "en" ? "zh" : "en";
  const docsHref = docsUrlFor(locale, docsOrigin);
  return (
    <div className="mx-auto grid min-h-dvh w-full max-w-7xl grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] px-4 sm:px-8 lg:px-12">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line bg-canvas/90 py-3 backdrop-blur-md">
        <a
          href={pathFor(locale)}
          className="inline-flex items-center gap-2 text-lg font-bold tracking-tight"
        >
          <img src="/favicon.svg" alt="" aria-hidden className="size-6 shrink-0" />
          <span>Kipivo</span>
        </a>
        <nav
          className="flex flex-wrap items-center gap-3 text-sm sm:gap-5"
          aria-label={copy(m.publicNav)}
        >
          <a href={docsHref} className="underline-offset-4 hover:underline">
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
          {page === "home" && (
            <a
              href="/sign-in"
              className="rounded-full border border-line bg-panel px-3 py-1.5 font-semibold hover:bg-raised"
            >
              {copy(m.publicEmailSignIn)}
            </a>
          )}
        </nav>
      </header>
      {page === "privacy" || page === "terms" ? (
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
        <main id="main" tabIndex={-1} className="min-w-0">
          <section className="grid items-center gap-8 py-12 sm:gap-12 sm:py-20 lg:grid-cols-[minmax(0,.85fr)_minmax(0,1.15fr)]">
            <div className="grid gap-5">
              <h1 className="max-w-[13ch] text-[clamp(2.5rem,5.7vw,5.25rem)] leading-[1.02] font-semibold tracking-[-.045em] text-balance">
                {copy(m.publicHeadline)}
              </h1>
              <p className="max-w-[50ch] leading-relaxed text-muted-foreground sm:text-lg">
                {copy(m.publicDescription)}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href="/console"
                  className="rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground hover:brightness-90"
                >
                  {copy(m.publicEnterConsole)}
                </a>
                <a
                  href={docsHref}
                  className="rounded-full border border-line bg-panel px-5 py-2.5 text-sm font-semibold hover:bg-raised"
                >
                  {copy(m.publicDocsTitle)}
                </a>
              </div>
            </div>
            <PublicProof locale={locale} />
          </section>
          <section aria-labelledby="workflow" className="border-t border-line py-10 sm:py-14">
            <h2 id="workflow" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              {copy(m.publicWorkflowTitle)}
            </h2>
            <ol className="mt-6 grid divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
              {(
                [
                  [m.publicWorkflowDispatch, m.publicWorkflowDispatchDetail],
                  [m.publicWorkflowIsolate, m.publicWorkflowIsolateDetail],
                  [m.publicWorkflowReview, m.publicWorkflowReviewDetail],
                ] as const
              ).map(([title, detail], index) => (
                <li key={title.name} className="min-w-0 py-4 md:px-6 md:first:ps-0 md:last:pe-0">
                  <span className="font-mono text-sm text-info">{index + 1}.</span>
                  <h3 className="mt-2 font-semibold">{copy(title)}</h3>
                  <p className="mt-2 max-w-[45ch] text-sm leading-relaxed text-muted-foreground">
                    {copy(detail)}
                  </p>
                </li>
              ))}
            </ol>
          </section>
          <section
            aria-labelledby="get-kipivo"
            className="grid min-w-0 gap-5 border-t border-line py-10 sm:py-14 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
          >
            <div>
              <h2 id="get-kipivo" className="text-2xl font-semibold tracking-tight">
                {copy(m.publicGetKipivo)}
              </h2>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm font-medium">
                <a className="underline underline-offset-4" href="/console">
                  Web
                </a>
                <a
                  className="underline underline-offset-4"
                  href="https://github.com/kipivo/kipivo/releases"
                >
                  {copy(m.publicDesktopDownload)}
                </a>
                <a
                  className="underline underline-offset-4"
                  href={androidApkUrl ?? `${docsHref}/quickstart`}
                >
                  {copy(androidApkUrl ? m.publicDocsAndroidDownload : m.publicDocsAndroid)}
                </a>
              </div>
            </div>
            <PublicCommands locale={locale} origin={origin} />
          </section>
          {signIn && (
            <section className="mx-auto w-full max-w-lg rounded-panel border border-line bg-panel p-5 shadow-card sm:p-8">
              {signIn}
            </section>
          )}
        </main>
      )}
      <PublicFooter locale={locale} />
    </div>
  );
}
