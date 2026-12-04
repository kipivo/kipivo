import * as m from "@kipivo/i18n/messages";
import { isLocale, type Locale } from "@kipivo/i18n/runtime";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@kipivo/ui/components/dropdown-menu";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  CommandLineIcon,
  GitPullRequestIcon,
  Globe02Icon,
  Icon,
  LaptopIcon,
  SmartPhone01Icon,
} from "@kipivo/ui/icons";
import { notFound, useHydrated } from "@tanstack/react-router";
import { PublicCapabilities } from "./public-capabilities";
import { PublicCommands } from "./public-commands";
import { PublicFooter } from "./public-footer";
import { PublicProof } from "./public-proof";
import { PublicRunLoop } from "./public-run-loop";
import { docsUrlFor, pathFor, publicLanguages, type PublicPage } from "./public-seo";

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

const languageLabels = { en: m.publicEnglishLabel, zh: m.publicChineseLabel };

export function PublicSite({
  locale,
  onLocaleChange,
  page = "home",
  signedIn = false,
  origin,
  docsOrigin,
  androidApkUrl,
}: {
  locale: Locale;
  onLocaleChange?: (locale: Locale) => void;
  page?: PublicPage;
  signedIn?: boolean;
  origin?: string;
  docsOrigin?: string;
  androidApkUrl?: string;
}) {
  const hydrated = useHydrated();
  const copy: PublicCopy = (message) => message({}, { locale });
  const docsHref = docsUrlFor(locale, docsOrigin);
  const webHref = signedIn ? "/console" : "/sign-in";
  return (
    <div className="mx-auto grid min-h-dvh w-full max-w-[90rem] grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] px-5 sm:px-10 lg:px-16">
      <header className="sticky top-0 z-20 flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-background/95 py-3">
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
            {copy(m.publicDocsLabel)}
          </a>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              disabled={!hydrated}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-control px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-expanded:bg-muted aria-expanded:text-foreground sm:min-h-8"
            >
              <Icon icon={Globe02Icon} size={16} aria-hidden />
              <span className="sr-only">{copy(m.language)}: </span>
              <span className="sr-only sm:not-sr-only" lang={locale}>
                {copy(languageLabels[locale])}
              </span>
              <Icon icon={ArrowDown01Icon} size={12} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={locale} onValueChange={onLocaleChange}>
                {publicLanguages.map((language) => (
                  <DropdownMenuRadioItem
                    key={language}
                    value={language}
                    lang={language}
                    closeOnClick
                    render={
                      onLocaleChange || language === locale ? undefined : (
                        <a href={pathFor(language, page)} hrefLang={language} />
                      )
                    }
                  >
                    {copy(languageLabels[language])}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {page === "home" &&
            (signedIn ? (
              <a
                href="/console"
                className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 font-semibold text-primary-foreground transition-opacity hover:opacity-90 sm:px-4"
              >
                {copy(m.publicEnterConsole)}
                <Icon icon={ArrowRight01Icon} size={15} aria-hidden />
              </a>
            ) : (
              <a
                href="/sign-in"
                className="rounded-full border border-input px-3.5 py-1.5 font-semibold transition-colors hover:bg-muted sm:px-4"
              >
                {copy(m.publicEmailSignIn)}
              </a>
            ))}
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
            <h1 className="max-w-[20ch] text-[clamp(2.75rem,7.2vw,6rem)] leading-[1.01] font-semibold tracking-[-.04em] text-balance">
              {copy(m.publicHeadline)}
            </h1>
            <div className="flex flex-wrap items-end justify-between gap-6">
              <p className="max-w-[48ch] text-base leading-relaxed text-muted-foreground sm:text-xl">
                {copy(m.publicDescription)}
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href={webHref}
                  className="inline-flex min-h-11 items-center gap-3 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
                >
                  {copy(signedIn ? m.publicEnterConsole : m.publicEmailSignIn)}
                  <Icon icon={ArrowRight01Icon} size={18} aria-hidden />
                </a>
                <a
                  href={docsHref}
                  className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-5 text-sm font-semibold transition-colors hover:bg-muted"
                >
                  {copy(m.publicDocsTitle)}
                </a>
              </div>
            </div>
          </section>

          <PublicProof locale={locale} />

          <section aria-labelledby="workflow" className="grid gap-10 py-14 sm:py-20">
            <div className="grid gap-8 lg:grid-cols-[minmax(0,.85fr)_minmax(0,1.15fr)] lg:gap-12">
              <h2
                id="workflow"
                className="max-w-[18ch] text-3xl font-semibold tracking-tight text-balance sm:text-5xl"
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
            </div>
            <PublicRunLoop locale={locale} />
          </section>

          <PublicCapabilities locale={locale} />

          <GetKipivo
            copy={copy}
            locale={locale}
            docsHref={docsHref}
            webHref={webHref}
            origin={origin}
            androidApkUrl={androidApkUrl}
          />

          <section
            aria-labelledby="closing-cta"
            className="my-10 flex flex-wrap items-center justify-between gap-6 rounded-panel border border-border bg-sidebar p-6 text-sidebar-foreground sm:p-8"
          >
            <div className="grid gap-1.5">
              <h2 id="closing-cta" className="text-xl font-semibold tracking-tight sm:text-2xl">
                {copy(signedIn ? m.publicSignedInHeading : m.publicGetStarted)}
              </h2>
              {signedIn && (
                <p className="max-w-[56ch] text-sm leading-relaxed text-muted-foreground">
                  {copy(m.publicSignedInBody)}
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={webHref}
                className="inline-flex min-h-11 items-center gap-3 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
              >
                {copy(signedIn ? m.publicEnterConsole : m.publicEmailSignIn)}
                <Icon icon={ArrowRight01Icon} size={18} aria-hidden />
              </a>
              {!signedIn && (
                <a
                  href="/sign-up"
                  className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-5 text-sm font-semibold transition-colors hover:bg-muted"
                >
                  {copy(m.publicCreateAccount)}
                </a>
              )}
            </div>
          </section>
        </main>
      )}
      <PublicFooter locale={locale} docsHref={docsHref} />
    </div>
  );
}

function GetKipivo({
  copy,
  locale,
  docsHref,
  webHref,
  origin,
  androidApkUrl,
}: {
  copy: PublicCopy;
  locale: Locale;
  docsHref: string;
  webHref: string;
  origin?: string;
  androidApkUrl?: string;
}) {
  const targets = [
    [Globe02Icon, m.publicWebLabel, webHref],
    [LaptopIcon, m.publicDesktopDownload, "https://github.com/kipivo/kipivo/releases"],
    [
      SmartPhone01Icon,
      androidApkUrl ? m.publicDocsAndroidDownload : m.publicDocsAndroid,
      androidApkUrl ?? `${docsHref}/quickstart`,
    ],
    [GitPullRequestIcon, m.publicSourceCode, "https://github.com/kipivo/kipivo"],
  ] as const;
  return (
    <section
      aria-labelledby="get-kipivo"
      className="grid min-w-0 items-start gap-8 border-t border-border py-14 sm:py-16 lg:grid-cols-[minmax(0,.85fr)_minmax(0,1.15fr)] lg:gap-12"
    >
      <div>
        <h2 id="get-kipivo" className="text-3xl font-semibold tracking-tight sm:text-4xl">
          {copy(m.publicGetKipivo)}
        </h2>
        <ul className="mt-5 max-w-md divide-y divide-border border-y border-border">
          {targets.map(([icon, title, href]) => (
            <li key={href}>
              <a
                className="group flex min-h-11 items-center gap-3 rounded-sm px-1 text-sm font-semibold transition-colors hover:bg-muted"
                href={href}
              >
                <Icon icon={icon} size={18} aria-hidden className="text-muted-foreground" />
                <span className="flex-1">{copy(title)}</span>
                <Icon
                  icon={ArrowRight01Icon}
                  size={16}
                  aria-hidden
                  className="text-muted-foreground transition-colors group-hover:text-foreground"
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
