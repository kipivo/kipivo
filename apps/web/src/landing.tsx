import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { ArrowRight01Icon, Icon, Shield01Icon } from "@kipivo/ui/icons";
import type { ReactNode } from "react";

export function AuthHeading({ children }: { children: ReactNode }) {
  return <h2 className="text-3xl leading-tight font-semibold tracking-tight">{children}</h2>;
}

export function Landing({ children, locale }: { children: ReactNode; locale: Locale }) {
  return (
    <div className="mx-auto w-full max-w-[72rem] px-5 sm:px-8 lg:px-12">
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-border py-3">
        <a href="/" className="inline-flex items-center gap-2 text-lg font-bold tracking-tight">
          <img src="/favicon.svg" alt="" className="size-7" />
          Kipivo
        </a>
        <a
          href={`/${locale}/docs`}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          {m.publicDocsTitle({}, { locale })}
          <Icon icon={ArrowRight01Icon} size={15} aria-hidden />
        </a>
      </header>
      <div className="grid min-h-[min(40rem,calc(100svh-10rem))] items-center gap-8 py-9 sm:py-14 lg:grid-cols-[minmax(0,.95fr)_minmax(0,1.05fr)] lg:gap-12">
        <aside className="relative hidden min-h-92 flex-col justify-end overflow-hidden rounded-panel bg-accent p-9 text-accent-foreground lg:flex">
          <Icon icon={Shield01Icon} size={32} aria-hidden className="mb-auto" />
          <p className="max-w-[16ch] text-[clamp(2rem,4vw,3.5rem)] leading-[1.05] font-semibold tracking-tight text-balance">
            {m.publicHeadline({}, { locale })}
          </p>
        </aside>
        <section
          aria-label={m.publicSignIn({}, { locale })}
          className="mx-auto grid w-full max-w-[30rem] min-w-0 gap-5 rounded-panel border border-border bg-card p-5 text-card-foreground sm:p-8"
        >
          {children}
        </section>
      </div>
    </div>
  );
}
