import * as m from "@kipivo/i18n/messages";
import { isLocale, type Locale } from "@kipivo/i18n/runtime";
import {
  ArrowRight01Icon,
  ArrowRight02Icon,
  CommandLineIcon,
  GitPullRequestIcon,
  Globe02Icon,
  Icon,
  LaptopIcon,
  SmartPhone01Icon,
} from "@kipivo/ui/icons";
import { notFound } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PublicCommands } from "./public-commands";
import { PublicFooter } from "./public-footer";
import { PublicProof } from "./public-proof";
import { docsUrlFor, pathFor, type PublicPage } from "./public-seo";

export function parsePublicParams({ lang }: { lang: string }) {
  if (!isLocale(lang)) throw notFound();
  return { lang };
}

const workflow = [
  [ArrowRight02Icon, m.publicWorkflowDispatch, m.publicWorkflowDispatchDetail],
  [CommandLineIcon, m.publicWorkflowIsolate, m.publicWorkflowIsolateDetail],
  [GitPullRequestIcon, m.publicWorkflowReview, m.publicWorkflowReviewDetail],
] as const;

type PublicCopy = (message: typeof m.publicDocsTitle) => string;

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
  const copy: PublicCopy = (message) => message({}, { locale });
  const other = locale === "en" ? "zh" : "en";
  const docsHref = docsUrlFor(locale, docsOrigin);
  return (
    <div className="mx-auto grid min-h-dvh w-full max-w-[90rem] grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] px-5 sm:px-10 lg:px-16">
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border py-3">
        <a
          href={pathFor(locale)}
          className="inline-flex items-center gap-2 text-lg font-bold tracking-tight"
        >
          <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
          <span>Kipivo</span>
        </a>
        <nav
          className="flex flex-wrap items-center gap-3 text-xs font-medium sm:gap-6 sm:text-sm"
          aria-label={copy(m.publicNav)}
        >
          <a href={docsHref} className="underline-offset-4 hover:underline">
            {copy(m.publicDocsTitle)}
          </a>
          <a
            href={pathFor(other, page)}
            hrefLang={other}
            lang={other}
            className="inline-flex items-center gap-1.5 text-muted-foreground underline-offset-4 hover:underline"
          >
            <Icon icon={Globe02Icon} size={16} aria-hidden className="hidden sm:block" />
            {copy(other === "en" ? m.publicEnglishLabel : m.publicChineseLabel)}
          </a>
          {page === "home" && (
            <a
              href="/sign-in"
              className="rounded-full border border-input px-3.5 py-1.5 font-semibold hover:bg-muted sm:px-4"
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
          <section className="grid gap-6 pt-12 pb-10 sm:gap-9 sm:pt-20 lg:pt-24 lg:pb-14">
            <h1 className="max-w-[22ch] text-[clamp(2.85rem,7.4vw,6.3rem)] leading-[.99] font-semibold tracking-[-.04em] text-balance">
              {copy(m.publicHeadline)}
            </h1>
            <div className="flex flex-wrap items-end justify-between gap-5">
              <p className="max-w-[46ch] text-base leading-relaxed text-muted-foreground sm:text-xl">
                {copy(m.publicDescription)}
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href="/console"
                  className="inline-flex min-h-11 items-center gap-3 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground hover:brightness-90"
                >
                  {copy(m.publicEnterConsole)}
                  <Icon icon={ArrowRight01Icon} size={18} aria-hidden />
                </a>
                <a
                  href={docsHref}
                  className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-5 text-sm font-semibold hover:bg-muted"
                >
                  {copy(m.publicDocsTitle)}
                </a>
              </div>
            </div>
          </section>
          <PublicProof locale={locale} />
          <section
            aria-labelledby="workflow"
            className="grid gap-8 py-12 sm:py-16 lg:grid-cols-[minmax(0,.85fr)_minmax(0,1.15fr)] lg:gap-12"
          >
            <h2
              id="workflow"
              className="max-w-[18ch] text-3xl font-semibold tracking-tight sm:text-5xl"
            >
              {copy(m.publicWorkflowTitle)}
            </h2>
            <ol className="divide-y divide-border border-y border-border">
              {workflow.map(([icon, title, detail]) => (
                <li
                  key={title.name}
                  className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-4 py-5"
                >
                  <span className="grid size-10 place-items-center rounded-control bg-accent text-accent-foreground">
                    <Icon icon={icon} size={20} aria-hidden />
                  </span>
                  <div>
                    <h3 className="font-semibold">{copy(title)}</h3>
                    <p className="mt-1 max-w-[58ch] text-sm leading-relaxed text-muted-foreground">
                      {copy(detail)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
          <GetKipivo
            copy={copy}
            locale={locale}
            docsHref={docsHref}
            origin={origin}
            androidApkUrl={androidApkUrl}
          />
          {signIn && (
            <section className="mx-auto my-10 max-w-lg rounded-panel border border-border bg-card p-5 sm:p-8">
              {signIn}
            </section>
          )}
        </main>
      )}
      <PublicFooter locale={locale} />
    </div>
  );
}

function GetKipivo({
  copy,
  locale,
  docsHref,
  origin,
  androidApkUrl,
}: {
  copy: PublicCopy;
  locale: Locale;
  docsHref: string;
  origin?: string;
  androidApkUrl?: string;
}) {
  const targets = [
    [Globe02Icon, m.publicWebLabel, "/console"],
    [LaptopIcon, m.publicDesktopDownload, "https://github.com/kipivo/kipivo/releases"],
    [
      SmartPhone01Icon,
      androidApkUrl ? m.publicDocsAndroidDownload : m.publicDocsAndroid,
      androidApkUrl ?? `${docsHref}/quickstart`,
    ],
  ] as const;
  return (
    <section
      aria-labelledby="get-kipivo"
      className="grid min-w-0 items-start gap-8 border-t border-border py-10 sm:py-14 lg:grid-cols-[minmax(0,.85fr)_minmax(0,1.15fr)] lg:gap-12"
    >
      <div>
        <h2 id="get-kipivo" className="text-3xl font-semibold tracking-tight sm:text-4xl">
          {copy(m.publicGetKipivo)}
        </h2>
        <ul className="mt-5 max-w-md divide-y divide-border border-y border-border">
          {targets.map(([icon, title, href]) => (
            <li key={href}>
              <a
                className="group flex min-h-11 items-center gap-3 rounded-sm px-1 text-sm font-semibold hover:bg-muted"
                href={href}
              >
                <Icon icon={icon} size={18} aria-hidden className="text-muted-foreground" />
                <span className="flex-1">{copy(title)}</span>
                <Icon
                  icon={ArrowRight01Icon}
                  size={16}
                  aria-hidden
                  className="text-muted-foreground group-hover:text-foreground"
                />
              </a>
            </li>
          ))}
        </ul>
      </div>
      <PublicCommands locale={locale} origin={origin} />
    </section>
  );
}
