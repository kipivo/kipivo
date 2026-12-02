import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { ArrowRight01Icon, Icon } from "@kipivo/ui/icons";
import type { ReactNode } from "react";
import { PublicFooter } from "../features/marketing/public-footer";

export const authLink =
  "rounded-sm font-medium text-accent-foreground underline underline-offset-4 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export function AuthHeading({ children }: { children: ReactNode }) {
  return <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{children}</h1>;
}

export function AuthLayout({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const docsHref = `/${locale}/docs`;
  const navigationLink =
    "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";
  return (
    <div className="mx-auto grid min-h-[min(48rem,100svh)] w-full max-w-6xl grid-rows-[auto_1fr_auto] px-5 sm:px-8 lg:px-12">
      <header className="flex min-h-16 items-center justify-between gap-3 border-b border-border py-3">
        <a
          href="/"
          className={`inline-flex items-center gap-2 text-lg font-bold tracking-tight ${navigationLink}`}
        >
          <img src="/favicon.svg" alt="" className="size-7" />
          Kipivo
        </a>
        <a
          href={docsHref}
          className={`inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline ${navigationLink}`}
        >
          {m.publicDocsTitle({}, { locale })}
          <Icon icon={ArrowRight01Icon} size={15} aria-hidden />
        </a>
      </header>
      <main id="main" tabIndex={-1} className="grid min-w-0 place-items-center py-8 sm:py-12">
        <div className="grid w-full max-w-md min-w-0 gap-5 rounded-panel border border-border bg-card p-5 text-card-foreground shadow-card sm:p-8">
          {children}
        </div>
      </main>
      <PublicFooter locale={locale} docsHref={docsHref} />
    </div>
  );
}
