import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@kipivo/ui/components/dropdown-menu";
import { ArrowDown01Icon, ArrowRight01Icon, Globe02Icon, Icon } from "@kipivo/ui/icons";
import { useHydrated } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PublicFooter } from "../features/marketing/public-footer";
import { publicLanguages } from "../features/marketing/public-seo";

export const authLink =
  "rounded-sm font-medium text-accent-foreground underline decoration-accent-foreground/45 underline-offset-4 transition-colors hover:decoration-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

const languageLabels = { en: m.publicEnglishLabel, zh: m.publicChineseLabel };

export function AuthHeading({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      {icon && (
        <span className="grid size-10 shrink-0 place-items-center rounded-control bg-accent text-accent-foreground">
          {icon}
        </span>
      )}
      <h1 className="text-2xl font-semibold tracking-[-0.025em] text-balance text-foreground">
        {children}
      </h1>
    </div>
  );
}

export function AuthFooterBand({
  children,
  align = "center",
}: {
  children: ReactNode;
  align?: "center" | "start";
}) {
  return (
    <div
      className={`-mx-5 -mb-6 mt-1 flex items-center border-t border-border bg-sidebar/55 px-5 py-3.5 text-sm text-muted-foreground sm:-mx-8 sm:-mb-8 sm:px-8 ${
        align === "center" ? "justify-center" : "justify-start"
      }`}
    >
      {children}
    </div>
  );
}

export function AuthLayout({ children }: { children: ReactNode }) {
  const { locale, setLocale, t } = useLocale();
  const hydrated = useHydrated();
  const docsHref = `/${locale}/docs`;
  const navigationLink =
    "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

  return (
    <div className="mx-auto grid min-h-dvh w-full max-w-6xl grid-rows-[auto_1fr_auto] px-5 sm:px-8 lg:px-12">
      <header className="flex min-h-16 items-center justify-between gap-3 border-b border-border py-3">
        <a
          href="/"
          className={`inline-flex items-center gap-2 text-lg font-bold tracking-tight ${navigationLink}`}
        >
          <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
          <span>Kipivo</span>
        </a>
        <div className="flex items-center gap-3 sm:gap-5">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              disabled={!hydrated}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-control px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-expanded:bg-muted aria-expanded:text-foreground sm:text-sm"
            >
              <Icon icon={Globe02Icon} size={16} aria-hidden />
              <span className="sr-only">{t(m.language)}: </span>
              <span className="sr-only sm:not-sr-only" lang={locale}>
                {t(languageLabels[locale])}
              </span>
              <Icon icon={ArrowDown01Icon} size={12} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup
                value={locale}
                onValueChange={(value) => {
                  if (isLocale(value)) setLocale(value);
                }}
              >
                {publicLanguages.map((language) => (
                  <DropdownMenuRadioItem
                    key={language}
                    value={language}
                    lang={language}
                    closeOnClick
                  >
                    {t(languageLabels[language])}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <a
            href={docsHref}
            className={`inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline ${navigationLink}`}
          >
            {t(m.publicDocsTitle)}
            <Icon icon={ArrowRight01Icon} size={15} aria-hidden />
          </a>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="grid min-w-0 place-items-center py-10 sm:py-16">
        <div className="grid w-full max-w-[26rem] min-w-0 gap-5 overflow-hidden rounded-panel border border-border bg-card px-5 py-6 text-card-foreground shadow-card sm:px-8 sm:py-8">
          {children}
        </div>
      </main>
      <PublicFooter locale={locale} docsHref={docsHref} />
    </div>
  );
}
